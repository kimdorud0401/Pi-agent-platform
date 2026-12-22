import { spawn, spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import path from "node:path";

const WIN = process.platform === "win32";

/** Ends the runner, its services and their Pi processes. Linux: a command a session started in a group of its own (Pi's shell tool, scripts) is not in it. */
function killTree(pid) {
  if (WIN) spawnSync("taskkill", ["/pid", String(pid), "/t", "/f"], { windowsHide: true });
  else try { process.kill(-pid, "SIGKILL"); } catch {} // the group is gone already
}

/**
 * Starts tools/single-node.mjs the way the app does: with an IPC channel (the runner stops when it closes)
 * and its output appended to logFile.
 * @param {{ nodeExe: string, platformDir: string, envFile: string, logFile: string, cwd: string, env?: NodeJS.ProcessEnv }} o
 */
export function startRunner({ nodeExe, platformDir, envFile, logFile, cwd, env = process.env }) {
  mkdirSync(path.dirname(logFile), { recursive: true });
  const log = openSync(logFile, "a");
  const child = spawn(nodeExe, [path.join(platformDir, "tools", "single-node.mjs"), envFile], { cwd, env, stdio: ["ignore", log, log, "ipc"], windowsHide: true, detached: !WIN }); // Linux: its own process group, which killTree ends as one
  closeSync(log); // the child holds its own copy
  /** @type {{ code: number | null, signal: string | null } | null} */
  let exit = null;
  const exited = new Promise((resolve) => {
    // Only a failed spawn (no pid, e.g. nodeExe is missing) means it never ran; any other error leaves a running process.
    child.on("error", (e) => { if (child.pid === undefined) { exit ??= { code: null, signal: String(e.message) }; resolve(exit); } });
    child.once("exit", (code, signal) => { exit = { code, signal }; resolve(exit); });
  });
  return {
    exited,
    pid: child.pid,
    /** null while it runs */
    exit: () => exit,
    /** Asks it to stop and waits; past `deadlineMs` the whole process tree is killed. */
    async stop(deadlineMs = 20_000) {
      if (exit) return exit;
      if (child.connected) child.send("stop", () => {}); // a send that fails because it is exiting already is not an error
      let timer;
      const late = new Promise((r) => { timer = setTimeout(() => r(null), deadlineMs); });
      const done = await Promise.race([exited, late]);
      clearTimeout(timer);
      if (done) return done;
      if (child.pid) killTree(child.pid);
      return exited;
    },
  };
}
