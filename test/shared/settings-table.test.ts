import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// @ts-expect-error plain JS modules without type declarations
import { ownedSettings } from "../../desktop/lib/settings.mjs";
import { SETTINGS, checkValue, intRange, settingOf } from "../../src/shared/settings-table.ts";

const check = (key: string, raw: string) => checkValue(settingOf(key)!, raw);

test("예시 파일의 키와 표의 키가 같음", () => {
  const text = readFileSync("single-node.env.example", "utf8");
  const fileKeys = new Set([...text.matchAll(/^#? ?([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]));
  const tableKeys = SETTINGS.map((s) => s.key);
  assert.equal(new Set(tableKeys).size, tableKeys.length, "중복 없음");
  assert.deepEqual([...new Set(tableKeys)].sort(), [...fileKeys].sort());
});

test("종류별 개수", () => {
  const n = (k: string) => SETTINGS.filter((s) => s.kind === k).length;
  assert.deepEqual([n("edit"), n("file"), n("secret")], [25, 41, 5]);
});

test("checkValue", () => {
  for (const v of ["0", "1.5", "abc"]) assert.ok(check("MAX_ACTIVE", v));
  assert.equal(check("MAX_ACTIVE", "1"), null);
  assert.equal(check("DRAIN_SEC", "0"), null);
  assert.ok(check("DRAIN_SEC", "3601"));
  assert.equal(check("SESSION_HOURS", "0.5"), null);
  for (const v of ["0", "-1", "x"]) assert.ok(check("SESSION_HOURS", v));
  for (const v of ["true", "false"]) assert.equal(check("KEY_LOGIN", v), null);
  assert.ok(check("KEY_LOGIN", "yes"));
  assert.equal(check("WIKI_PROFILE", "lot-wiki"), null);
  assert.ok(check("WIKI_PROFILE", "../x"));
  assert.ok(check("RANGE_BYTES", "1048575"));
  assert.ok(check("SESSION_RETENTION_DAYS", "0"));
  for (const v of ["1", "30", "240"]) assert.equal(check("CONFIRM_WAIT_MIN", v), null, v);
  for (const v of ["0", "241"]) assert.ok(check("CONFIRM_WAIT_MIN", v), v);
  for (const v of ["https://registry.npmjs.org", "http://10.0.0.1:4873/npm/"]) assert.equal(check("EXTENSION_NPM_REGISTRY", v), null, v);
  for (const v of ["ftp://x/", "https://u:p@x/", "https://x/?a=1", "https://x/#f", "x", "https://x/a b", "https://x/\"q"]) assert.ok(check("EXTENSION_NPM_REGISTRY", v), v);
});

test("intRange", () => {
  assert.deepEqual(intRange("DRAIN_SEC"), { def: 60, min: 0, max: 3600 });
  assert.equal(intRange("MAX_ACTIVE").max, Number.MAX_SAFE_INTEGER);
  assert.throws(() => intRange("KEY_LOGIN"));
});

test("the keys the desktop app rewrites at each start are not editable on the screen", () => {
  for (const k of Object.keys(ownedSettings("/d", 1, 2, "/w"))) assert.notEqual(settingOf(k)?.kind, "edit", k);
});
