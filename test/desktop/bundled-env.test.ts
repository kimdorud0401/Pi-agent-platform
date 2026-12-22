import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error a plain JS module without type declarations
import { bundledEnv } from "../../desktop/lib/bundled-env.mjs";

const all = () => true;

test("bundledEnv(Linux): 넣은 도구는 PATH 맨 뒤, GTK 자료 폴더는 채워졌을 때만 XDG_DATA_DIRS 맨 뒤", () => {
  const o = { platform: "linux", resourcesPath: "/opt/x y/resources" }, bin = "/opt/x y/resources/linux/bin", share = "/opt/x y/resources/linux/share";
  assert.deepEqual(bundledEnv({ ...o, env: { PATH: "/usr/bin" }, exists: all }), { PATH: `/usr/bin:${bin}`, XDG_DATA_DIRS: `/usr/local/share:/usr/share:${share}` });
  assert.deepEqual(bundledEnv({ ...o, env: {}, exists: (f: string) => f === bin }), { PATH: `/usr/local/bin:/usr/bin:/bin:${bin}` });
  assert.equal(bundledEnv({ ...o, env: { PATH: "/a", XDG_DATA_DIRS: "/mine" }, exists: all }).XDG_DATA_DIRS, `/mine:${share}`);
  assert.deepEqual(bundledEnv({ ...o, env: { PATH: "/a" }, exists: () => false }), {});
});

test("bundledEnv(Windows): 넣은 도구는 PATH 맨 뒤이고 다른 변수는 더하지 않음", () => {
  const o = { platform: "win32", resourcesPath: "C:\\Users\\a b\\MAGENTA Cowork\\resources" }, bin = "C:\\Users\\a b\\MAGENTA Cowork\\resources\\windows\\bin";
  assert.deepEqual(bundledEnv({ ...o, env: { PATH: "C:\\Windows\\system32;C:\\Windows" }, exists: all }), { PATH: `C:\\Windows\\system32;C:\\Windows;${bin}` });
  assert.deepEqual(bundledEnv({ ...o, env: {}, exists: all }), { PATH: bin });
  assert.deepEqual(bundledEnv({ ...o, env: { PATH: "C:\\a" }, exists: () => false }), {});
});
