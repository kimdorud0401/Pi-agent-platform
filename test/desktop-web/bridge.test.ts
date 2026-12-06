import { test } from "node:test";
import assert from "node:assert/strict";
import { bridge, type Cowork } from "../../desktop/web/src/bridge.ts";

test("bridge: window가 없거나 cowork가 없으면 null(개발 중 브라우저)", () => {
  assert.equal(bridge(undefined), null);
  assert.equal(bridge({}), null);
});
test("bridge: preload가 내준 cowork를 그대로 돌려줌", () => {
  const cowork: Cowork = { pickFolder: async () => null, readCards: async () => ({ cards: [] }), writeCards: async () => {}, piVersions: async () => ({ installed: [], available: { versions: [] }, busy: null, last: null }), installPi: async () => ({ ok: true, text: "" }), removePi: async () => ({ ok: true, text: "" }) };
  assert.equal(bridge({ cowork }), cowork);
});
