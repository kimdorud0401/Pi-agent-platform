// Fake docker/podman: node fake-runtime.mjs <stateDir> <runtime args...>
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const [stateDir, ...args] = process.argv.slice(2);
mkdirSync(stateDir, { recursive: true });
appendFileSync(path.join(stateDir, "calls.jsonl"), JSON.stringify(args) + "\n");
const stateFile = (name) => path.join(stateDir, `${name}.json`);

if (args[0] === "run") {
  const i = args.indexOf("test-image");
  let name = "", label = "", cwd = process.cwd();
  const env = {};
  for (let k = 1; k < i; k++) {
    if (args[k] === "--name") name = args[++k];
    else if (args[k] === "--label") label = args[++k];
    else if (args[k] === "-w") cwd = args[++k];
    else if (args[k] === "-e") {
      const kv = args[++k];
      const eq = kv.indexOf("=");
      // Like docker: a bare `-e NAME` takes the value from this (the runtime client's) environment, and is left out when unset there.
      if (eq < 0) { if (process.env[kv] !== undefined) env[kv] = process.env[kv]; }
      else env[kv.slice(0, eq)] = kv.slice(eq + 1);
    }
  }
  let inner = args.slice(i + 1);
  // The run-path wrapper (container.ts RUN_PATH_SH: sh -c <script> sh <folders> <command...>), done here without a shell.
  if (inner[0] === "sh" && inner[1] === "-c") { env.PATH = `${inner[4]}:${env.PATH ?? ""}`; inner = inner.slice(5); }
  const child = spawn(inner[0] === "node" ? process.execPath : inner[0], inner.slice(1), { cwd, env, stdio: "inherit" });
  writeFileSync(stateFile(name), JSON.stringify({ pid: child.pid, label, id: `id-${name}` }));
  child.on("exit", (code) => {
    // rm-mode "fail"/"hang" simulate a runtime that cannot remove: the container stays listed even after its client died
    const keep = existsSync(path.join(stateDir, "rm-mode")) && ["fail", "hang"].includes(readFileSync(path.join(stateDir, "rm-mode"), "utf8").trim());
    if (!keep) rmSync(stateFile(name), { force: true });
    process.exit(code ?? 1);
  });
} else if (args[0] === "rm") {
  // A test writes "fail" or "hang" to <stateDir>/rm-mode to simulate a broken runtime.
  const mode = existsSync(path.join(stateDir, "rm-mode")) ? readFileSync(path.join(stateDir, "rm-mode"), "utf8").trim() : "";
  if (mode === "fail") {
    console.error("daemon not reachable");
    process.exit(3);
  }
  // Real docker: `run --rm` auto-removal racing `rm -f` gives rc=1 "already in progress"; a removed container gives "No such container".
  // Both modes still remove the container; "failkeep" fails without removing it.
  const failMsg = { inprogress: "Error response from daemon: removal of container NAME is already in progress", nosuch: "Error response from daemon: No such container: NAME" }[mode];
  if (failMsg || mode === "failkeep") {
    for (const name of args.slice(2)) {
      if (mode !== "failkeep") try { process.kill(JSON.parse(readFileSync(stateFile(name), "utf8")).pid); } catch {}
      if (mode !== "failkeep") rmSync(stateFile(name), { force: true });
      console.error(failMsg ? failMsg.replace("NAME", name) : "Error response from daemon: cannot remove container " + name + ": device busy");
    }
    process.exit(1);
  }
  if (mode === "hang") setInterval(() => {}, 1000);
  else for (const name of args.slice(2)) {
    if (!existsSync(stateFile(name))) continue;
    try {
      process.kill(JSON.parse(readFileSync(stateFile(name), "utf8")).pid);
    } catch {}
    rmSync(stateFile(name), { force: true });
  }
} else if (args[0] === "inspect") { // like docker: names and ids; prints the id of what exists, "No such object" for the rest
  let bad = false;
  for (const n of args.slice(3)) {
    const f = readdirSync(stateDir).find((x) => x.endsWith(".json") && x !== "calls.jsonl" && (x === `${n}.json` || JSON.parse(readFileSync(path.join(stateDir, x), "utf8")).id === n));
    if (f) console.log(JSON.parse(readFileSync(path.join(stateDir, f), "utf8")).id);
    else { console.error(`Error: No such object: ${n}`); bad = true; }
  }
  if (bad) process.exitCode = 1;
} else if (args[0] === "ps") {
  const want = args[args.indexOf("--filter") + 1].replace(/^label=/, "");
  const byName = want.startsWith("name=") ? want.slice(5).replace(/^\^|\$$/g, "") : undefined;
  if (byName !== undefined) {
    if (existsSync(stateFile(byName))) console.log(byName);
  } else for (const f of readdirSync(stateDir)) {
    if (f === "calls.jsonl" || !f.endsWith(".json")) continue;
    if (JSON.parse(readFileSync(path.join(stateDir, f), "utf8")).label === want) console.log(f.slice(0, -5));
  }
}
