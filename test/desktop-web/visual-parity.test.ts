import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

// ADR 0006: the app screen keeps its own copy of the web screen's files; the visual-element and copy pieces must not drift.
const SHARED = ["md.ts", "md-html.ts", "visual.ts", "plain-text.ts", "export.ts", "CopyBtn.tsx", "api.ts", "confirm-card.ts", "ConfirmCard.tsx", "reattach.ts"];
const file = (p: string) => readFileSync(path.resolve(import.meta.dirname, "../..", p));

for (const f of SHARED) {
  test(`${f}: 웹 화면과 앱 화면의 파일이 같은 바이트다`, () => {
    assert.ok(file(`web/src/${f}`).equals(file(`desktop/web/src/${f}`)), f);
  });
}
