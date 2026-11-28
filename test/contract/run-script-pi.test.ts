// Real-Pi contract test for the run_script session tool (needs env PI_CLI, or tools/pi-runtime via npm run test:pi).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { SessionManager } from "../../src/agent-server/session-manager.ts";
import { paths } from "../../src/shared/paths.ts";
import { startFakeModel } from "../fixtures/fake-model.mjs";

const T = { skip: !process.env.PI_CLI, timeout: 60000 };

// Real Pi through SessionManager with a real script root: the model asks for run_script, the script runs on the host.
async function viaManager(scripts: string[], call: object) {
  const model = await startFakeModel();
  const root = mkdtempSync(path.join(tmpdir(), "rs-pi-"));
  const p = paths(path.join(root, "nfs"), path.join(root, "logs"));
  mkdirSync(path.join(p.profileDir("p"), "agent"), { recursive: true });
  writeFileSync(path.join(p.profileDir("p"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.0", model: "internal/fake", tools: ["read", "grep", "find", "ls"], scripts }));
  writeFileSync(path.join(p.profileDir("p"), "agent", "models.json"), JSON.stringify({ providers: { internal: { baseUrl: model.baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }] } } }));
  const scriptRoot = path.join(root, "scripts");
  mkdirSync(path.join(scriptRoot, "b1"), { recursive: true });
  writeFileSync(path.join(scriptRoot, "b1", "hello.mjs"), `console.log("SCRIPT-OUT " + process.argv.slice(2).join("|") + " " + process.env.AGENT_PROFILE); process.exit(4);`);
  const logs: string[] = [];
  const m = new SessionManager({ nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), serverId: "s", addr: "s:1", maxActive: 5, extraPathRoots: [], localRunDir: path.join(root, "local"),
    adapters: { pi: piAdapter }, cliPathFor: () => process.env.PI_CLI ?? "", leaseTtlMs: 5000, renewMs: 500, scriptRoot, log: (l) => logs.push(l) });
  await m.start();
  try {
    const s = await m.create({ profile: "p", owner: "u1" });
    model.queueToolCall("run_script", call);
    await m.send("p", s.id, "go");
    const body = model.lastBody();
    const sys = readFileSync(path.join(root, "local", "p", s.id, "agent", "APPEND_SYSTEM.md"), "utf8");
    return { result: JSON.stringify((body.messages ?? []).filter((x: any) => x.role === "tool").map((x: any) => x.content)), names: (body.tools ?? []).map((t: any) => t.function?.name ?? t.name) as string[], logs, sys };
  } finally { await m.stop(); await model.close(); rmSync(root, { recursive: true, force: true }); }
}

test("실제 Pi(SessionManager): run_script는 스크립트를 실행하고 종료 코드와 출력을 도구 결과로 돌려준다", T, async () => {
  const r = await viaManager(["b1"], { bundle: "b1", file: "hello.mjs", args: ["a b", "c"] });
  assert.ok(r.names.includes("run_script"), String(r.names));
  assert.ok(r.result.includes("종료 코드: 4") && r.result.includes("SCRIPT-OUT a b|c p"), r.result);
  assert.ok(r.sys.includes("[스크립트]") && r.sys.includes("- b1: hello.mjs"), r.sys);
  assert.ok(r.logs.some((l) => /^run_script profile=p session=\S+ bundle=b1 file=hello\.mjs exit=4 ms=\d+$/.test(l)), String(r.logs));
});

test("실제 Pi(SessionManager): 배정 안 된 묶음은 거절이 도구 결과에 보이고, 배정이 없으면 도구가 선언되지 않는다", T, async () => {
  const r = await viaManager(["b1"], { bundle: "other", file: "hello.mjs" });
  assert.ok(r.result.includes("unknown script bundle") && !r.result.includes("SCRIPT-OUT"), r.result);
  const none = await viaManager([], { bundle: "b1", file: "hello.mjs" });
  assert.ok(!none.names.includes("run_script"), String(none.names));
  assert.ok(!none.result.includes("SCRIPT-OUT"), none.result);
});
