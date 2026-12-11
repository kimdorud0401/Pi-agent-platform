import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { bridge, type Cowork } from "../../desktop/web/src/bridge.ts";

test("bridge: window가 없거나 cowork가 없으면 null(개발 중 브라우저)", () => {
  assert.equal(bridge(undefined), null);
  assert.equal(bridge({}), null);
});
test("bridge: preload가 내준 cowork를 그대로 돌려줌", () => {
  const cowork: Cowork = { pickFolder: async () => null, readCards: async () => ({ cards: [] }), writeCards: async () => {}, piVersions: async () => ({ installed: [], available: { versions: [] }, busy: null, last: null }), installPi: async () => ({ ok: true, text: "" }), removePi: async () => ({ ok: true, text: "" }), attention: async () => {} };
  assert.equal(bridge({ cowork }), cowork);
});

test("attention: preload, 주 프로세스 처리기, bridge 타입에 같이 있고 불리언만 받는다", () => {
  const read = (p: string) => readFileSync(path.resolve(import.meta.dirname, "../..", p), "utf8");
  assert.match(read("desktop/preload.cjs"), /attention: \(on\) => ipcRenderer\.invoke\("cowork:attention", on === true\)/);
  assert.match(read("desktop/web/src/bridge.ts"), /attention\(on: boolean\): Promise<void>/);
  const main = read("desktop/main.mjs");
  const h = main.slice(main.indexOf('ipcMain.handle("cowork:attention"'));
  assert.ok(h.slice(0, 600).includes("fromGateway(e)") && h.includes('typeof on !== "boolean"') && h.includes("win.flashFrame(") && h.includes("win.setTitle("));
  // a page reloaded, replaced or lost ends its attention (not the in-page #view routing)
  assert.ok(main.includes('wc.on("did-navigate", calm)') && main.includes('wc.on("render-process-gone", calm)') && !main.includes('"did-navigate-in-page", calm'));
});
