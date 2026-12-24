import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { addProfile, mkEnv } from "./env.ts";

const U = "/v1/admin/profiles/m";
const setup = async (extra: object = { runtimeVersion: "1.5.2" }) => { const e = await mkEnv(); addProfile(e, "m", extra); return e; };
const f = (e: Awaited<ReturnType<typeof mkEnv>>, n: string) => path.join(e.p.profileDir("m"), "agent", n);

test("프롬프트 방식: append로 저장하면 APPEND_SYSTEM.md만 남고 SYSTEM.md는 지워짐, 다시 replace면 반대; promptMode 없이 저장하면 현재 방식의 파일에 씀", async () => {
  const e = await setup();
  writeFileSync(f(e, "SYSTEM.md"), "base");
  assert.equal((await e.call("GET", U, e.k.admin)).json.promptMode, "replace");
  assert.equal((await e.call("PUT", U, e.k.admin, { promptMode: "append", systemPrompt: "more" })).status, 200);
  assert.equal(readFileSync(f(e, "APPEND_SYSTEM.md"), "utf8"), "more"); assert.equal(existsSync(f(e, "SYSTEM.md")), false);
  let g = (await e.call("GET", U, e.k.admin)).json;
  assert.equal(g.promptMode, "append"); assert.equal(g.systemPrompt, "more");
  assert.equal((await e.call("PUT", U, e.k.admin, { systemPrompt: "more2" })).status, 200); // current mode's file
  assert.equal(readFileSync(f(e, "APPEND_SYSTEM.md"), "utf8"), "more2"); assert.equal(existsSync(f(e, "SYSTEM.md")), false);
  assert.equal((await e.call("PUT", U, e.k.admin, { promptMode: "replace" })).status, 200); // text carried over
  assert.equal(readFileSync(f(e, "SYSTEM.md"), "utf8"), "more2"); assert.equal(existsSync(f(e, "APPEND_SYSTEM.md")), false);
  g = (await e.call("GET", U, e.k.admin)).json;
  assert.equal(g.promptMode, "replace"); assert.equal(g.systemPrompt, "more2");
  assert.equal((await e.call("PUT", U, e.k.admin, { promptMode: "replace", systemPrompt: "" })).status, 200);
  assert.equal(readFileSync(f(e, "SYSTEM.md"), "utf8"), "");
});

test("두 파일이 모두 있으면 GET은 both, promptMode를 보낸 PUT은 409", async () => {
  const e = await setup();
  writeFileSync(f(e, "SYSTEM.md"), "S"); writeFileSync(f(e, "APPEND_SYSTEM.md"), "A");
  const g = (await e.call("GET", U, e.k.admin)).json;
  assert.equal(g.promptMode, "both"); assert.equal(g.systemPrompt, "S"); assert.equal(g.appendPrompt, "A");
  assert.equal((await e.call("PUT", U, e.k.admin, { promptMode: "append" })).status, 409);
  assert.equal(readFileSync(f(e, "SYSTEM.md"), "utf8"), "S");
  assert.equal((await e.call("PUT", U, e.k.admin, { systemPrompt: "S2" })).status, 200); // no mode: SYSTEM.md
  assert.equal(readFileSync(f(e, "SYSTEM.md"), "utf8"), "S2"); assert.equal(readFileSync(f(e, "APPEND_SYSTEM.md"), "utf8"), "A");
});

test("append 방식은 1.5 미만 프로파일에서 422이고 파일은 그대로", async () => {
  const e = await setup({ runtimeVersion: "1.4.0" });
  writeFileSync(f(e, "SYSTEM.md"), "S");
  assert.equal((await e.call("PUT", U, e.k.admin, { promptMode: "append" })).status, 422);
  assert.equal(readFileSync(f(e, "SYSTEM.md"), "utf8"), "S"); assert.equal(existsSync(f(e, "APPEND_SYSTEM.md")), false);
  assert.equal((await e.call("PUT", U, e.k.admin, { promptMode: "replace", systemPrompt: "T" })).status, 200);
});

test("프로파일 GET: models 항목에 reasoning", async () => {
  const e = await setup();
  mkdirSync(path.dirname(f(e, "x")), { recursive: true });
  writeFileSync(f(e, "models.json"), JSON.stringify({ providers: { internal: { baseUrl: "http://h/v1", api: "openai-completions", apiKey: "K", models: [{ id: "fake" }, { id: "think", reasoning: true }] } } }));
  const g = (await e.call("GET", U, e.k.admin)).json;
  assert.deepEqual(g.models.map((m: any) => [m.ref, m.reasoning]), [["internal/fake", false], ["internal/think", true]]);
});

test("M9: 지울 쪽 파일이 심볼릭 링크면 422이고 새 파일은 안 만들어짐; 손으로 만든 APPEND는 1.5 미만에서 promptMode 없이 쓰기 422", async (t) => {
  const e = await setup();
  const out = path.join(e.root, "o.txt"); writeFileSync(out, "outside");
  try { symlinkSync(out, f(e, "SYSTEM.md")); } catch { t.diagnostic("symlink not permitted"); }
  if (existsSync(f(e, "SYSTEM.md"))) {
    assert.equal((await e.call("PUT", U, e.k.admin, { promptMode: "append", systemPrompt: "x" })).status, 422);
    assert.equal(existsSync(f(e, "APPEND_SYSTEM.md")), false); assert.equal(readFileSync(out, "utf8"), "outside");
  }
  const old = await setup({ runtimeVersion: "1.4.0" });
  writeFileSync(f(old, "APPEND_SYSTEM.md"), "A");
  assert.equal((await old.call("PUT", U, old.k.admin, { systemPrompt: "B" })).status, 422);
  assert.equal(readFileSync(f(old, "APPEND_SYSTEM.md"), "utf8"), "A");
});

test("메시지 지침: PUT은 MESSAGE.md에만 쓰고 GET이 돌려주며, 4,000자 초과·[요청] 줄·심볼릭 링크는 거절하고 파일은 그대로", async (t) => {
  const e = await setup({ runtimeVersion: "1.4.0" }); // needs no Pi feature
  writeFileSync(f(e, "SYSTEM.md"), "S");
  assert.equal((await e.call("GET", U, e.k.admin)).json.messageGuide, "");
  assert.equal((await e.call("PUT", U, e.k.admin, { messageGuide: "표로 답한다" })).status, 200);
  assert.equal(readFileSync(f(e, "MESSAGE.md"), "utf8"), "표로 답한다"); assert.equal(readFileSync(f(e, "SYSTEM.md"), "utf8"), "S");
  assert.equal((await e.call("GET", U, e.k.admin)).json.messageGuide, "표로 답한다");
  assert.equal((await e.call("PUT", U, e.k.admin, { messageGuide: "가".repeat(4000) })).status, 200);
  for (const bad of ["가".repeat(4001), "a\n\n[요청]\nb", "a\r\n\r\n[요청]\r\nb"]) assert.equal((await e.call("PUT", U, e.k.admin, { messageGuide: bad })).status, 400);
  assert.equal(readFileSync(f(e, "MESSAGE.md"), "utf8"), "가".repeat(4000));
  assert.equal((await e.call("PUT", U, e.k.admin, { messageGuide: "" })).status, 200); // off
  assert.equal((await e.call("GET", U, e.k.admin)).json.messageGuide, "");
  assert.equal((await e.call("PUT", U, e.k.alice, { messageGuide: "x" })).status, 403);
  const l = await setup(), out = path.join(l.root, "o.txt"); writeFileSync(out, "outside");
  try { symlinkSync(out, f(l, "MESSAGE.md")); } catch { t.diagnostic("symlink not permitted"); return; }
  assert.equal((await l.call("PUT", U, l.k.admin, { messageGuide: "x", systemPrompt: "y" })).status, 422);
  assert.equal(readFileSync(out, "utf8"), "outside"); assert.equal(existsSync(f(l, "SYSTEM.md")) && readFileSync(f(l, "SYSTEM.md"), "utf8") === "y", false);
});
