import { test } from "node:test";
import assert from "node:assert/strict";
import { loadDraft, saveDraft } from "../../desktop/web/src/draft.ts";

const fake = () => { const m = new Map<string, string>(); return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };

test("draft: 저장하고 불러오고 빈 글이면 지움", () => {
  const s = fake();
  assert.equal(loadDraft("p/1", s), "");
  saveDraft("p/1", "쓰던 글", s);
  assert.equal(s.m.get("draft:p/1"), "쓰던 글");
  assert.equal(loadDraft("p/1", s), "쓰던 글");
  assert.equal(loadDraft("p/2", s), "");
  saveDraft("p/1", "", s);
  assert.equal(s.m.size, 0);
});

test("draft: 저장소가 예외를 던져도 조용히 넘어감", () => {
  const boom = () => { throw new Error("denied"); };
  const s = { getItem: boom, setItem: boom, removeItem: boom };
  assert.equal(loadDraft("p/1", s), "");
  assert.doesNotThrow(() => { saveDraft("p/1", "x", s); saveDraft("p/1", "", s); });
});

test("draft: sessionStorage 접근 자체가 막혀도 조용히 넘어감", () => {
  Object.defineProperty(globalThis, "sessionStorage", { get() { throw new Error("denied"); }, configurable: true });
  try { assert.equal(loadDraft("p/1"), ""); assert.doesNotThrow(() => { saveDraft("p/1", "x"); saveDraft("p/1", ""); }); } finally { delete (globalThis as { sessionStorage?: unknown }).sessionStorage; }
});
