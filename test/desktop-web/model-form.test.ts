import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyRow, formOf, parseJsonObject, refsOf, toServerBody } from "../../desktop/web/src/admin/model-form.ts";
import type { StoredServer } from "../../desktop/web/src/admin/model-form.ts";

const stored: StoredServer = {
  name: "a", baseUrl: "u", api: "openai-completions", hasKey: true, keyNeedsReview: false, headerNames: ["X-Org"], updatedAt: "",
  models: [{ id: "m1", contextWindow: 32000, reasoning: false, cost: { input: 1, output: 2, cacheRead: 0.5, cacheWrite: 0 }, thinkingLevelMap: { high: "h" } }], usedBy: [],
};

test("빈 숫자 칸은 보내지 않음", () => {
  const f = formOf(null);
  f.baseUrl = " u "; f.models = [{ ...emptyRow("m"), contextWindow: "", maxTokens: "4096", costIn: "" }];
  assert.deepEqual(toServerBody(f, null), { baseUrl: "u", api: "openai-completions", models: [{ id: "m", maxTokens: 4096 }] });
  f.models[0].contextWindow = "12.5";
  assert.throws(() => toServerBody(f, null), /정수/);
});

test("키를 비우면 apiKey 없음", () => {
  const f = formOf(stored);
  assert.deepEqual(toServerBody(f, stored), {}, "unchanged form sends nothing (unknown model fields and cache costs survive the round trip)");
  f.apiKey = "k"; assert.equal(toServerBody(f, stored).apiKey, "k");
  f.apiKey = "한글"; assert.throws(() => toServerBody(f, stored), /영문/);
  const g = formOf(stored);
  g.models[0].costOut = "3"; g.delHeaders = ["X-Org"]; g.newHeaders = [{ name: "X-New", value: "v" }];
  const b = toServerBody(g, stored);
  assert.deepEqual(b.headers, { "X-Org": null, "X-New": "v" });
  assert.deepEqual(b.models, [{ id: "m1", thinkingLevelMap: { high: "h" }, contextWindow: 32000, cost: { cacheRead: 0.5, cacheWrite: 0, input: 1, output: 3 } }]);
});

test("JSON이 객체가 아니면 오류", () => {
  assert.equal(parseJsonObject("  "), null);
  assert.deepEqual(parseJsonObject('{"a":1}'), { a: 1 });
  for (const t of ["[1]", "3", "null", "{x"]) assert.throws(() => parseJsonObject(t, "호환 설정"), /호환 설정 오류/, t);
  const f = formOf(stored); f.compat = "[]";
  assert.throws(() => toServerBody(f, stored), /객체/);
  f.compat = ""; assert.deepEqual(toServerBody(f, { ...stored, compat: { x: 1 } }), { compat: null });
});

test("refsOf: 서버 순서, 체크 순서", () => {
  assert.deepEqual(refsOf({ a: ["x", "y/z"], b: ["q"], c: [] }), ["a/x", "a/y/z", "b/q"]);
});
