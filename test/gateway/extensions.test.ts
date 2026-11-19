import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { addProfile, mkEnv } from "./env.ts";

const U = (n: string) => `/v1/admin/profiles/${n}/extensions`;

test("확장 목록: npm 설치/미설치, 상대·절대·없는 경로, 객체 형태, builtin, files, autoLoad", async () => {
  const e = await mkEnv();
  addProfile(e, "x", { runtimeVersion: "1.5.2", piExtensions: true });
  const agent = path.join(e.p.profileDir("x"), "agent");
  mkdirSync(path.join(agent, "npm", "node_modules", "@sc", "scoped"), { recursive: true });
  mkdirSync(path.join(agent, "npm", "node_modules", "plain"), { recursive: true });
  mkdirSync(path.join(agent, "extensions", "adir"), { recursive: true });
  writeFileSync(path.join(agent, "extensions", "a.ts"), "");
  const abs = path.join(e.root, "shared-ext"); mkdirSync(abs);
  writeFileSync(path.join(agent, "settings.json"), JSON.stringify({
    packages: ["npm:@sc/scoped@1.2.3", "npm:plain@2", { source: "npm:gone" }, "git:github.com/a/b", "./rel", abs, path.join(e.root, "nope")],
    extensions: ["builtin:mcp", "x/rel.ts"],
  }));
  const r = await e.call("GET", U("x"), e.k.admin);
  assert.equal(r.status, 200);
  assert.equal(r.json.autoLoad, true);
  assert.deepEqual(r.json.files.sort((a: any, b: any) => a.name.localeCompare(b.name)), [{ name: "a.ts", kind: "file" }, { name: "adir", kind: "dir" }]);
  assert.deepEqual(r.json.packages.map((x: any) => [x.kind, x.installed, x.warning]), [
    ["npm", true, undefined], ["npm", true, undefined], ["npm", false, undefined], ["git", null, undefined],
    ["local", null, "relative"], ["local", true, undefined], ["local", false, "missing"],
  ]);
  assert.deepEqual(r.json.extensions.map((x: any) => [x.source, x.installed, x.warning]), [["builtin:mcp", null, undefined], ["x/rel.ts", null, "relative"]]);
  addProfile(e, "old", { runtimeVersion: "1.4.0" });
  assert.equal((await e.call("GET", U("old"), e.k.admin)).json.autoLoad, false);
});

test("확장 목록: 200개 상한, 깨진 settings.json 422, 프로파일 없음 404, 관리자만", async () => {
  const e = await mkEnv();
  addProfile(e, "x", { runtimeVersion: "1.5.2" });
  const f = path.join(e.p.profileDir("x"), "agent", "settings.json");
  writeFileSync(f, JSON.stringify({ packages: Array.from({ length: 250 }, (_, i) => `./p${i}`) }));
  assert.equal((await e.call("GET", U("x"), e.k.admin)).json.packages.length, 200);
  writeFileSync(f, "{oops");
  assert.equal((await e.call("GET", U("x"), e.k.admin)).status, 422);
  assert.equal((await e.call("GET", U("nope"), e.k.admin)).status, 404);
  assert.equal((await e.call("GET", U("p1"), e.k.alice)).status, 403);
});
