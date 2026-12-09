import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import type { StartSpec } from "./adapter.ts";

export type Mount = { path: string; readOnly: boolean };
export type ContainerConfig = {
  runtime: string[]; // command + leading args
  image: string; network: string; user: string; memory: string; pids: number; extraArgs: string[];
  serverTag: string; // hash8(server id)
  // CONTAINER_RUNTIME with more than one element (sudo -n podman, ssh host docker): the client may not get this server's environment,
  // and docker/podman skip a bare `-e NAME` that is not set, so a profile with secrets is refused instead (session-manager.ts).
  wrapped?: boolean;
};
export const WRAPPED_SECRETS = "this profile has secret environment variables, which cannot reach a container when CONTAINER_RUNTIME is a command with arguments (such as sudo); remove them or run the container runtime directly";
export type ContainerSetup = ContainerConfig | { missing: string[] };

export const hash8 = (s: string): string => createHash("sha256").update(s).digest("hex").slice(0, 8);

const strArray = (name: string, raw: string, nonEmpty: boolean): string[] => {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    throw new Error(`${name} is not valid JSON`);
  }
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || (nonEmpty && !x)) || (nonEmpty && v.length === 0))
    throw new Error(`${name} must be a JSON array of ${nonEmpty ? "non-empty " : ""}strings${nonEmpty ? " (at least one)" : ""}`);
  return v as string[];
};

export function parseContainerEnv(env: NodeJS.ProcessEnv, serverId: string): ContainerSetup {
  const missing = ["CONTAINER_RUNTIME", "CONTAINER_IMAGE", "CONTAINER_NETWORK"].filter((k) => !env[k]);
  const rt = env.CONTAINER_RUNTIME;
  const runtime = !rt ? [] : rt.startsWith("[") ? strArray("CONTAINER_RUNTIME", rt, true) : [rt];
  const user = env.CONTAINER_USER || (process.getuid ? `${process.getuid()}:${process.getgid!()}` : "");
  if (!user) missing.push("CONTAINER_USER");
  else if (!/^\d+:\d+$/.test(user)) throw new Error("CONTAINER_USER must be <uid>:<gid>");
  const memory = env.CONTAINER_MEMORY || "1g";
  if (!/^\d+[bkmg]?$/i.test(memory)) throw new Error("CONTAINER_MEMORY must look like 512m or 1g");
  const pidsRaw = env.CONTAINER_PIDS || "256";
  if (!/^\d+$/.test(pidsRaw) || Number(pidsRaw) < 1) throw new Error("CONTAINER_PIDS must be an integer >= 1");
  const extraArgs = env.CONTAINER_EXTRA_ARGS ? strArray("CONTAINER_EXTRA_ARGS", env.CONTAINER_EXTRA_ARGS, false) : [];
  if (missing.length) return { missing };
  return {
    runtime, image: env.CONTAINER_IMAGE!, network: env.CONTAINER_NETWORK!, user, memory, pids: Number(pidsRaw), extraArgs,
    serverTag: hash8(serverId), ...(runtime.length > 1 ? { wrapped: true } : {}),
  };
}

export const containerName = (cfg: ContainerConfig, profile: string, sessionId: string): string =>
  `agent-${cfg.serverTag}-${profile}-${hash8(sessionId)}`;

// Run paths go first on the image's PATH. The folders ride as $1, never inside the script text (a quote or $ in a name stays a name),
// and the command's own program (node) is found on the image's PATH before the change, so a run path cannot stand in for Pi.
export const RUN_PATH_SH = 'p=$1; c=$(command -v "$2") || exit 127; shift 2; export PATH="$p:$PATH"; exec "$c" "$@"';

export function containerArgs(spec: StartSpec, cfg: ContainerConfig, env: Record<string, string>, command: string[]): string[] {
  const secret = spec.secretEnv ?? {};
  return [
    "run", "-i", "--rm", "--name", containerName(cfg, spec.profile.name, spec.sessionId), "--label", `agent-server=${cfg.serverTag}`,
    "--init", "--stop-timeout", "0", "--user", cfg.user, "--network", cfg.network, "--read-only", "--tmpfs", "/tmp", "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges", "--memory", cfg.memory, "--pids-limit", String(cfg.pids),
    ...(spec.container?.mounts ?? []).flatMap((m) => ["-v", `${m.path}:${m.path}${m.readOnly ? ":ro" : ""}`]),
    ...cfg.extraArgs,
    "-w", spec.cwd, "-e", "HOME=/tmp",
    ...Object.entries(env).filter(([k]) => k !== "PATH").flatMap(([k, v]) => ["-e", Object.hasOwn(secret, k) ? k : `${k}=${v}`]),
    cfg.image, ...(spec.pathDirs?.length ? ["sh", "-c", RUN_PATH_SH, "sh", spec.pathDirs.join(":"), ...command] : command),
  ];
}

/** Runs the runtime client with the server's environment; stdout is collected, never rejects on its own. */
const runtimeCall = (cfg: ContainerConfig, args: string[], timeoutMs?: number) =>
  new Promise<{ code: number | null; stdout: string; stderr: string; error?: Error }>((resolve) => {
    let stdout = "", stderr = "", done = false;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(cfg.runtime[0], [...cfg.runtime.slice(1), ...args], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) { // e.g. EINVAL for a .cmd on Windows: thrown synchronously
      return resolve({ code: null, error: error as Error, stdout, stderr });
    }
    const finish = (r: { code: number | null; error?: Error }) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ...r, stdout, stderr });
    };
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
      child.kill("SIGKILL");
      finish({ code: null, error: new Error(`timed out after ${timeoutMs} ms`) });
    }, timeoutMs);
    child.stdout!.setEncoding("utf8").on("data", (d) => (stdout += d));
    child.stderr!.setEncoding("utf8").on("data", (d) => (stderr = (stderr + d).slice(-2000)));
    child.on("error", (error) => finish({ code: null, error }));
    child.on("close", (code) => finish({ code }));
  });

// Failure text for operator logs: the error or exit code and the runtime's stderr tail, never the call's arguments.
const failure = (r: Awaited<ReturnType<typeof runtimeCall>>): string | undefined =>
  r.error ? r.error.message : r.code !== 0 ? `exit code ${r.code}${r.stderr.trim() ? `: ${r.stderr.trim().slice(-300)}` : ""}` : undefined;

/** `rm -f`: SIGKILL on docker, and on podman too thanks to `run --stop-timeout 0`. Returns a warning on failure, never rejects. */
export async function removeContainer(cfg: ContainerConfig, names: string[], timeoutMs = 20_000): Promise<string | undefined> {
  const rm = await runtimeCall(cfg, ["rm", "-f", ...names], timeoutMs);
  const why = failure(rm);
  if (!why) return undefined;
  // docker: `run --rm` auto-removal races our `rm -f` (rc=1 "already in progress" / "No such container"): the goal is reached.
  if (!rm.error && rm.stderr.trim().split(/\r?\n/).every((l) => /already in progress|No such container/i.test(l))) return undefined;
  // Any other failure only matters if a container is still there (inspect takes names and ids, `ps -aq` gives ids);
  // an unanswered check keeps the warning. Worst case is 2 x timeoutMs.
  const left = await runtimeCall(cfg, ["inspect", "--format", "{{.Id}}", ...names], timeoutMs);
  if (!left.error && !left.stdout.trim() && left.stderr.trim().split(/\r?\n/).every((l) => /no such/i.test(l))) return undefined;
  return `container rm ${names.join(" ")} failed: ${why}`;
}

export async function cleanupContainers(cfg: ContainerConfig, log?: (warning: string) => void): Promise<number> {
  const ps = await runtimeCall(cfg, ["ps", "-aq", "--filter", `label=agent-server=${cfg.serverTag}`], 20_000);
  if (ps.error || ps.code !== 0)
    throw new Error(`container runtime check failed: ${ps.error?.message ?? (ps.stderr.trim() || `exit code ${ps.code}`)}`);
  const names = ps.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const w = names.length ? await removeContainer(cfg, names) : undefined;
  if (w) log?.(w);
  return names.length;
}
