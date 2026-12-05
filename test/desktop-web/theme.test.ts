import { test } from "node:test";
import assert from "node:assert/strict";
import { applyTheme, currentTheme, loadTheme, saveTheme } from "../../desktop/web/src/theme.ts";

const fake = () => { const m = new Map<string, string>(); return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };

test("theme: 저장된 값이 없으면 어두움", () => { assert.equal(loadTheme(fake()), "dark"); });
test("theme: 저장하고 다시 읽음", () => { const s = fake(); saveTheme("light", s); assert.equal(s.m.get("cowork.theme"), "light"); assert.equal(loadTheme(s), "light"); });
test("theme: 이상한 값은 어두움", () => { const s = fake(); s.m.set("cowork.theme", "blue"); assert.equal(loadTheme(s), "dark"); });
test("theme: 저장소가 예외를 던져도 어두움으로 동작", () => { const boom = () => { throw new Error("denied"); }; assert.equal(loadTheme({ getItem: boom }), "dark"); assert.doesNotThrow(() => saveTheme("light", { setItem: boom })); });
test("theme: localStorage 접근 자체가 막혀도 어두움으로 동작", () => {
  Object.defineProperty(globalThis, "localStorage", { get() { throw new Error("denied"); }, configurable: true });
  try { assert.equal(loadTheme(), "dark"); assert.doesNotThrow(() => saveTheme("light")); } finally { delete (globalThis as { localStorage?: unknown }).localStorage; }
});
test("theme: 적용하면 data-theme가 바뀜", () => { const el = { dataset: {} as Record<string, string | undefined> }; applyTheme("light", el); assert.equal(el.dataset.theme, "light"); assert.equal(currentTheme(el), "light"); applyTheme("dark", el); assert.equal(currentTheme(el), "dark"); });
test("theme: 웹 화면의 키(theme)는 읽지도 쓰지도 않음", () => { const s = fake(); s.m.set("theme", "light"); assert.equal(loadTheme(s), "dark"); saveTheme("light", s); assert.equal(s.m.get("theme"), "light"); assert.equal(s.m.get("cowork.theme"), "light"); assert.equal(s.m.size, 2); });
