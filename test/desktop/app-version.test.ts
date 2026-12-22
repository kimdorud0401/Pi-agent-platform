import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error plain JS modules without type declarations
import { lockText, nextVersion, packageText } from "../../desktop/lib/app-version.mjs";

test("다음 번호: patch는 끝자리, minor는 가운데(끝자리 0), major는 앞자리(나머지 0)", () => {
  assert.equal(nextVersion("0.1.0", "patch"), "0.1.1");
  assert.equal(nextVersion("1.2.9", "patch"), "1.2.10");
  assert.equal(nextVersion("1.2.3", "minor"), "1.3.0");
  assert.equal(nextVersion("1.2.3", "major"), "2.0.0");
  assert.equal(nextVersion("1.2.3", "same"), "1.2.3"); // 두 번째 운영체제의 설치 파일
});

test("다음 번호: x.y.z가 아니거나 알 수 없는 종류는 던짐", () => {
  for (const bad of ["1.2", "1.2.3.4", "1.2.x", "v1.2.3", "1.2.3-beta", "-1.2.3", "01.2.3", "", " 1.2.3"]) assert.throws(() => nextVersion(bad, "patch"), /x\.y\.z/, bad);
  assert.throws(() => nextVersion(undefined, "patch"));
  assert.throws(() => nextVersion("1.2.3", "huge"), /unknown bump kind/);
});

const pkg = '{\r\n  "name": "magenta-cowork",\r\n  "version": "0.1.0",\r\n  "scripts": { "x": "y" },\r\n  "build": { "version": "9.9.9" }\r\n}\r\n';
const lock = '{\r\n  "name": "magenta-cowork",\r\n  "version": "0.1.0",\r\n  "lockfileVersion": 3,\r\n  "packages": {\r\n    "": {\r\n      "name": "magenta-cowork",\r\n      "version": "0.1.0",\r\n      "devDependencies": { "a": "1.0.0" }\r\n    },\r\n    "node_modules/a": {\r\n      "version": "0.1.0"\r\n    }\r\n  }\r\n}\r\n';

test("package.json: 최상위 version만 바뀌고 줄 끝과 맨 끝 줄바꿈은 그대로", () => {
  const out = packageText(pkg, "0.1.1");
  assert.equal(out, pkg.replace('"version": "0.1.0"', '"version": "0.1.1"'));
  assert.equal(JSON.parse(out).build.version, "9.9.9");
  assert.equal(packageText(pkg.replace(/\r\n/g, "\n").trimEnd(), "0.2.0"), pkg.replace(/\r\n/g, "\n").trimEnd().replace("0.1.0", "0.2.0"));
});

test("package-lock.json: 맨 위 두 version만 바뀌고 의존 패키지의 version은 그대로", () => {
  const out = lockText(lock, "0.1.1");
  const j = JSON.parse(out);
  assert.equal(j.version, "0.1.1");
  assert.equal(j.packages[""].version, "0.1.1");
  assert.equal(j.packages["node_modules/a"].version, "0.1.0");
  assert.equal(out.length, lock.length);
  assert.equal(lockText(lock, "0.1.0"), lock);
});

test("version 줄이 없으면 던짐", () => {
  assert.throws(() => packageText('{ "name": "x" }', "1.0.0"), /no top-level/);
  assert.throws(() => lockText(JSON.stringify({ version: "1.0.0", packages: {} }, null, 2), "1.0.1"), /packages/);
});
