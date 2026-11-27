import { spawn, type ChildProcess } from "node:child_process";

type Pending = { resolve: (msg: any) => void; reject: (err: Error) => void; timer: NodeJS.Timeout };
type ExitCb = (code: number | null, stderrTail: string) => void;

const STDERR_TAIL = 4096;
const CLOSE_GRACE_MS = 1000;
// One stdout line (a whole history answer is one line). A child that passes it is killed: its buffer would otherwise grow until the server, and every other session on it, runs out of memory.
const MAX_LINE_CHARS = 64 * 1024 * 1024;

// A listener's exception must not escape into a stream handler (it would become uncaught).
const safeCall = (fn: () => void) => {
  try {
    fn();
  } catch {}
};

/** Child process speaking newline-delimited JSON over stdin/stdout, with id-correlated requests. */
export class JsonlProcess {
  readonly pid: number;
  private child: ChildProcess;
  private pending = new Map<string, Pending>();
  private listeners = new Set<(msg: any) => void>();
  private exitCbs: ExitCb[] = [];
  private exit: { code: number | null } | undefined;
  private exitedPromise: Promise<void>;
  private markExited!: () => void;
  private seq = 0;
  private buf = "";
  private maxLine: number;
  private stderrTail = "";
  private closeTimer: NodeJS.Timeout | undefined;
  private afterKill: (() => Promise<void>) | undefined;
  private hook: Promise<void> | undefined; // set once SIGKILL is sent; every stop() waits for it

  constructor(command: string, args: string[], opts: { cwd: string; env: Record<string, string>; afterKill?: () => Promise<void>; maxLineChars?: number }) {
    this.afterKill = opts.afterKill;
    this.maxLine = opts.maxLineChars ?? MAX_LINE_CHARS;
    this.exitedPromise = new Promise((r) => (this.markExited = r));
    this.child = spawn(command, args, { cwd: opts.cwd, env: opts.env, stdio: ["pipe", "pipe", "pipe"] });
    this.pid = this.child.pid ?? -1;
    // setEncoding uses a StringDecoder, so a UTF-8 character split across chunks stays intact.
    this.child.stdout!.setEncoding("utf8");
    this.child.stdout!.on("data", (chunk: string) => this.onStdout(chunk));
    this.child.stderr!.setEncoding("utf8");
    this.child.stderr!.on("data", (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-STDERR_TAIL);
    });
    // A pipe read error must not become an uncaught exception; the exit path still ends the process' requests.
    this.child.stdout!.on("error", () => {});
    this.child.stderr!.on("error", () => {});
    // EPIPE after the child exits; the exit path already rejects pending requests.
    this.child.stdin!.on("error", () => {});
    this.child.on("error", () => {
      if (this.child.pid === undefined) this.finish(null); // spawn failure: no 'close' to rely on
    });
    // 'close' (not 'exit') so every stdout line is delivered before pending requests are rejected.
    this.child.on("close", (code) => this.finish(code));
    // A grandchild holding inherited stdio can delay 'close' forever; give up on it after a grace period.
    this.child.on("exit", (code) => {
      this.closeTimer = setTimeout(() => {
        this.child.stdout!.destroy();
        this.child.stderr!.destroy();
        this.finish(code);
      }, CLOSE_GRACE_MS);
    });
  }

  /** Last bytes the child wrote to stderr (for operator logs only). */
  get stderr(): string {
    return this.stderrTail;
  }

  request(cmd: Record<string, unknown>, timeoutMs = 30000): Promise<any> {
    if (this.exit) return Promise.reject(new Error("process exited"));
    const id = `r${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`request timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin!.write(JSON.stringify({ ...cmd, id }) + "\n");
    });
  }

  /** One line to the child without waiting for an answer (e.g. extension_ui_response); silent once the process has exited. */
  write(obj: Record<string, unknown>): void {
    if (this.exit) return;
    this.child.stdin!.write(JSON.stringify(obj) + "\n");
  }

  onEvent(cb: (msg: any) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  onExit(cb: ExitCb): void {
    if (this.exit) safeCall(() => cb(this.exit!.code, this.stderrTail));
    else this.exitCbs.push(cb);
  }

  async stop(graceMs = 5000): Promise<void> {
    if (this.exit) return this.hook;
    this.child.stdin!.end();
    const timer = setTimeout(() => this.forceKill(), graceMs);
    await this.exitedPromise;
    clearTimeout(timer);
    await this.hook;
  }

  private forceKill() {
    // Removal runs alongside the kill, not after the exit: a client that never exits must not keep the container alive.
    this.hook ??= Promise.resolve().then(() => this.afterKill?.()).catch(() => {});
    this.child.kill("SIGKILL");
    // Once the hook is done the client has nothing left to run; one that still has not exited is given up on.
    if (this.afterKill) void this.hook.then(() => setTimeout(() => this.finish(null), CLOSE_GRACE_MS).unref());
  }

  private onStdout(chunk: string) {
    this.buf += chunk;
    let i: number;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      let line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      this.onLine(line);
    }
    if (this.buf.length > this.maxLine) {
      this.buf = "";
      this.stderrTail = (this.stderrTail + `\n[stdout line over ${this.maxLine} chars: killed]`).slice(-STDERR_TAIL);
      this.child.stdout!.destroy(); // nothing more is read; the exit path rejects the pending requests
      this.forceKill();
    }
  }

  private onLine(line: string) {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg === null || typeof msg !== "object" || Array.isArray(msg)) return;
    const p = typeof msg.id === "string" ? this.pending.get(msg.id) : undefined;
    if (p) {
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      p.resolve(msg);
      return;
    }
    for (const cb of [...this.listeners]) safeCall(() => cb(msg));
  }

  private finish(code: number | null) {
    if (this.exit) return;
    clearTimeout(this.closeTimer);
    this.exit = { code };
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(`process exited (code ${code})`));
    }
    this.pending.clear();
    for (const cb of this.exitCbs.splice(0)) safeCall(() => cb(code, this.stderrTail));
    this.markExited();
  }
}
