import { test } from "node:test";
import assert from "node:assert/strict";
import { loadNavMini, saveNavMini } from "../../desktop/web/src/nav-mini.ts";

const fake = () => { const m = new Map<string, string>(); return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };

test("navMini: 저장된 값이 없으면 펼침", () => { assert.equal(loadNavMini(fake()), false); });
test("navMini: 접으면 저장하고, 펼치면 지움", () => { const s = fake(); saveNavMini(true, s); assert.equal(s.m.get("navMini"), "1"); assert.equal(loadNavMini(s), true); saveNavMini(false, s); assert.equal(s.m.size, 0); assert.equal(loadNavMini(s), false); });
test("navMini: localStorage 접근 자체가 막혀도 펼침으로 동작", () => {
  Object.defineProperty(globalThis, "localStorage", { get() { throw new Error("denied"); }, configurable: true });
  try { assert.equal(loadNavMini(), false); assert.doesNotThrow(() => { saveNavMini(true); saveNavMini(false); }); } finally { delete (globalThis as { localStorage?: unknown }).localStorage; }
});
test("navMini: 저장소가 예외를 던져도 펼침으로 동작",() => { const boom = () => { throw new Error("denied"); }; assert.equal(loadNavMini({ getItem: boom }), false); assert.doesNotThrow(() => { saveNavMini(true, { setItem: boom, removeItem: boom }); saveNavMini(false, { setItem: boom, removeItem: boom }); }); });
