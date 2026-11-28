// Real-Pi contract (needs env PI_CLI): an abort while the process is still starting, and one while the model call is running.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { SessionManager } from "../../src/agent-server/session-manager.ts";
import { paths } from "../../src/shared/paths.ts";
import { startFakeModel } from "../fixtures/fake-model.mjs";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("실제 Pi: 뜨는 중의 abort는 모델에 닿지 않고 run aborted, 실행 중 abort와 같은 오류, 다음 메시지는 같은 프로세스에서 돈다", { skip: !process.env.PI_CLI, timeout: 60_000 }, async () => {
  const model = await startFakeModel();
  const root = mkdtempSync(path.join(tmpdir(), "abort-pi-"));
  const p = paths(path.join(root, "nfs"), path.join(root, "logs"));
  mkdirSync(path.join(p.profileDir("p"), "agent"), { recursive: true });
  writeFileSync(path.join(p.profileDir("p"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake" }));
  writeFileSync(path.join(p.profileDir("p"), "agent", "models.json"),
    JSON.stringify({ providers: { internal: { baseUrl: model.baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }] } } }));
  let began!: () => void, open!: () => void;
  const starting = new Promise<void>((r) => (began = r)), gate = new Promise<void>((r) => (open = r));
  let starts = 0;
  const adapter = { ...piAdapter, start: async (spec: any) => { starts++; began(); await gate; return piAdapter.start(spec); } };
  const m = new SessionManager({
    nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), serverId: "s1", addr: "s1:1", maxActive: 5, extraPathRoots: [], localRunDir: path.join(root, "local"),
    adapters: { pi: adapter }, cliPathFor: () => process.env.PI_CLI!,
  });
  try {
    await m.start();
    const { id } = await m.create({ profile: "p", owner: "u" });
    const early = m.send("p", id, "early");
    early.catch(() => {});
    await starting;
    await m.abort("p", id);
    open();
    const e1: any = await early.then(() => null, (e) => e);
    assert.ok(e1, "the early-aborted turn must fail");
    assert.equal(e1.message, "run aborted");
    assert.equal(e1.statusCode, 502);
    assert.equal(model.calls(), 0); // the message never reached Pi's model call
    assert.equal(m.running("p", id), false);

    const ok = await m.send("p", id, "after");
    assert.match(ok.text, /from the fake model/);
    assert.equal(starts, 1); // the process that started for the aborted turn serves the next one

    model.setMode("hang");
    const calls = model.calls();
    const running = m.send("p", id, "slow");
    running.catch(() => {});
    for (let t = Date.now(); model.calls() === calls; await sleep(20)) if (Date.now() - t > 20_000) throw new Error("model call never came");
    await m.abort("p", id);
    const e2: any = await running.then(() => null, (e) => e);
    assert.deepEqual({ message: e2?.message, statusCode: e2?.statusCode }, { message: e1.message, statusCode: e1.statusCode });
    model.setMode("ok");
    assert.match((await m.send("p", id, "again")).text, /from the fake model/);
    assert.equal(starts, 1);
  } finally {
    await m.stop();
    await model.close();
    rmSync(root, { recursive: true, force: true });
  }
});
