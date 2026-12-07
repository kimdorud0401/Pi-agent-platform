// Real-Pi contract (needs env PI_CLI): the history read during a turn (live=1) that the screens' re-attach relies on (web/src/reattach.ts).
// Pi answers get_messages while a prompt streams, and once the first text event is out the history holds this turn's question.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { SessionManager } from "../../src/agent-server/session-manager.ts";
import { paths } from "../../src/shared/paths.ts";
import { startFakeModel } from "../fixtures/fake-model.mjs";

const userTexts = (ms: unknown[]) => ms.filter((m: any) => m?.role === "user").map((m: any) => JSON.stringify(m.content));

test("실제 Pi: 답이 흘러나오는 중에도 get_messages(live)가 바로 답하고, 첫 text 사건 뒤의 기록에는 이번 턴의 질문이 있다", { skip: !process.env.PI_CLI, timeout: 60_000 }, async () => {
  const model = await startFakeModel();
  const root = mkdtempSync(path.join(tmpdir(), "live-history-pi-"));
  const p = paths(path.join(root, "nfs"), path.join(root, "logs"));
  mkdirSync(path.join(p.profileDir("p"), "agent"), { recursive: true });
  writeFileSync(path.join(p.profileDir("p"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake" }));
  writeFileSync(path.join(p.profileDir("p"), "agent", "models.json"),
    JSON.stringify({ providers: { internal: { baseUrl: model.baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }] } } }));
  const m = new SessionManager({
    nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), serverId: "s1", addr: "s1:1", maxActive: 5, extraPathRoots: [], localRunDir: path.join(root, "local"),
    adapters: { pi: piAdapter }, cliPathFor: () => process.env.PI_CLI!,
  });
  try {
    await m.start();
    const { id } = await m.create({ profile: "p", owner: "u" });
    await m.send("p", id, "first question");

    model.setMode("stall");
    let firstText!: () => void;
    const texted = new Promise<void>((r) => (firstText = r));
    let settled = false;
    const run = m.send("p", id, "second question", { onEvent: (e) => { if (e.type === "text") firstText(); } });
    run.then(() => { settled = true; }, () => { settled = true; });
    await texted;
    const t0 = Date.now();
    const mid = await m.history("p", id, false, true);
    const took = Date.now() - t0;
    assert.equal(settled, false, "the turn must still be streaming");
    assert.ok(took < 2000, `live history took ${took} ms`); // asked directly, not after the turn nor after the 3 s fallback
    assert.match(userTexts(mid).at(-1) ?? "", /second question/); // this turn's question is in once text streams
    assert.equal(userTexts(mid).filter((u) => /first question/.test(u)).length, 1);

    model.release();
    assert.match((await run).text, /from the fake model/);
  } finally {
    model.release();
    await m.stop();
    await model.close();
    rmSync(root, { recursive: true, force: true });
  }
});
