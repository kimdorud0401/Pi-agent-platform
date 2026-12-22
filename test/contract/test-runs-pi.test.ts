// Real-Pi contract test for 시험 실행 (needs env PI_CLI, or tools/pi-runtime via npm run test:pi): the read files a rule checks come from the
// history Pi writes, so its toolCall and toolResult shapes must stay as src/gateway/test-runs.ts reads them.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { startFakeModel } from "../fixtures/fake-model.mjs";
import { mkEnv, sleep } from "../gateway/env.ts";

test("실제 Pi: 시험 실행은 성공한 read만 읽은 파일로 세고 끝난 세션을 지운다", { skip: !process.env.PI_CLI, timeout: 60000 }, async () => {
  const model = await startFakeModel();
  try {
    const e = await mkEnv({ maxActive: [2], cli: process.env.PI_CLI! } as any), U = "/v1/admin/profile-tests", dir = e.p.profileDir("p1"), lot = path.join(e.logRoot, "LOT-1");
    writeFileSync(path.join(dir, "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.8.0", model: "internal/fake" }));
    writeFileSync(path.join(dir, "agent", "models.json"), JSON.stringify({ providers: { internal: { baseUrl: model.baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }] } } }));
    mkdirSync(lot, { recursive: true });
    for (const f of ["read.log", "found.log"]) writeFileSync(path.join(lot, f), "vacuum low\n");
    await e.users.put("root", { admin: true });
    const id = (await e.call("POST", U, e.k.admin, { name: "s" })).json.id;
    assert.equal((await e.call("POST", `${U}/${id}/items`, e.k.admin, { question: "왜 멈췄나", lot: "LOT-1", must: [["FAKE model"]], mustNot: [], files: ["read.log", "missing.log", "found.log"] })).status, 201);
    model.queueToolCall("read", { path: path.join(lot, "read.log") });
    model.queueToolCall("read", { path: path.join(lot, "missing.log") });
    model.queueToolCall("grep", { pattern: "vacuum", path: path.join(lot, "found.log") });
    const run = await e.call("POST", `${U}/${id}/runs`, e.k.admin, { profiles: ["p1"], repeats: 1 });
    assert.equal(run.status, 202, run.text);
    let r: any;
    for (const end = Date.now() + 40000; (r = (await e.call("GET", `${U}/${id}/runs/${run.json.id}`, e.k.admin)).json).state === "running" && Date.now() < end; ) await sleep(100);
    assert.equal(r.state, "done", JSON.stringify(r));
    const [a] = r.answers;
    assert.deepEqual([a.error, a.files], [undefined, [path.join(lot, "read.log")]], JSON.stringify(a));
    assert.deepEqual(a.miss, [{ rule: "files", text: "missing.log" }, { rule: "files", text: "found.log" }]);
    assert.equal(model.calls(), 4);
    const left = (await e.call("GET", "/v1/sessions?profile=p1", e.k.admin)).json;
    assert.deepEqual(left, []);
    assert.ok(existsSync(path.join(e.p.profileTestsDir, `${id}.runs`, `${run.json.id}.jsonl`)));
  } finally { await model.close(); }
});
