import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { addProfile, mkEnv } from "./env.ts";

const U = "/v1/admin/profiles/m/prompts";
type Env = Awaited<ReturnType<typeof mkEnv>>;
const setup = async () => { const e = await mkEnv(); addProfile(e, "m", { runtimeVersion: "1.5.2" }); return e; };
const dir = (e: Env) => path.join(e.p.profileDir("m"), "agent", "prompts");

test("템플릿 저장·목록·읽기·삭제, description은 머리말 또는 첫 줄", async () => {
  const e = await setup();
  assert.deepEqual((await e.call("GET", U, e.k.admin)).json, []);
  assert.equal((await e.call("PUT", `${U}/hi`, e.k.admin, { content: "---\ndescription: Say hi\n---\nSay hi to $1." })).status, 200);
  assert.equal((await e.call("PUT", `${U}/plain`, e.k.admin, { content: "\n\n첫 줄 설명\n둘째" })).status, 200);
  assert.equal(readFileSync(path.join(dir(e), "hi.md"), "utf8"), "---\ndescription: Say hi\n---\nSay hi to $1.");
  const l = await e.call("GET", U, e.k.admin);
  assert.deepEqual(l.json.map((x: any) => [x.name, x.description]), [["hi", "Say hi"], ["plain", "첫 줄 설명"]]);
  assert.equal((await e.call("GET", `${U}/hi`, e.k.admin)).json.content, "---\ndescription: Say hi\n---\nSay hi to $1.");
  assert.equal((await e.call("GET", `${U}/none`, e.k.admin)).status, 404);
  assert.equal((await e.call("DELETE", `${U}/hi`, e.k.admin)).status, 204);
  assert.equal(existsSync(path.join(dir(e), "hi.md")), false);
  assert.equal((await e.call("DELETE", `${U}/hi`, e.k.admin)).status, 404);
  assert.equal((await e.call("GET", U, e.k.alice)).status, 403);
  const au = (await e.auditLines()).filter((x) => x.route.includes("prompts"));
  assert.ok(au.some((x) => x.method === "PUT" && x.target === "m" && x.id === "hi"));
});

test("이름 검증: 대문자·슬래시·예약어(skill, mcp)는 400", async () => {
  const e = await setup();
  for (const n of ["Hi", "a_b", "skill", "mcp", "model", "-x", "a".repeat(65)])
    assert.equal((await e.call("PUT", `${U}/${n}`, e.k.admin, { content: "x" })).status, 400, n);
  assert.notEqual((await e.call("PUT", `${U}/a%2Fb`, e.k.admin, { content: "x" })).status, 200);
  assert.equal(existsSync(dir(e)), false);
});

test("101번째는 409, 100,001바이트는 400, 1.5 미만 422", async () => {
  const e = await setup();
  mkdirSync(dir(e), { recursive: true });
  for (let i = 0; i < 100; i++) writeFileSync(path.join(dir(e), `t${i}.md`), "x");
  assert.equal((await e.call("PUT", `${U}/extra`, e.k.admin, { content: "x" })).status, 409);
  assert.equal((await e.call("PUT", `${U}/t5`, e.k.admin, { content: "y" })).status, 200); // replacing is fine
  assert.equal((await e.call("PUT", `${U}/t5`, e.k.admin, { content: "x".repeat(100_001) })).status, 400);
  assert.equal((await e.call("PUT", `${U}/t5`, e.k.admin, { content: "x".repeat(100_000) })).status, 200);
  addProfile(e, "old", { runtimeVersion: "1.4.0" });
  assert.equal((await e.call("PUT", "/v1/admin/profiles/old/prompts/a", e.k.admin, { content: "x" })).status, 422);
});

test("prompts 폴더나 파일이 심볼릭 링크면 422", async (t) => {
  const e = await setup();
  const out = path.join(e.root, "outside"); mkdirSync(out);
  writeFileSync(path.join(out, "x.md"), "secret");
  try { symlinkSync(out, dir(e), "junction"); } catch { return t.skip("symlink not permitted"); }
  assert.equal((await e.call("GET", U, e.k.admin)).status, 422);
  assert.equal((await e.call("PUT", `${U}/x`, e.k.admin, { content: "y" })).status, 422);
  assert.equal(readFileSync(path.join(out, "x.md"), "utf8"), "secret");
});

test("prompts 안의 파일 심볼릭 링크는 422", async (t) => {
  const e = await setup();
  mkdirSync(dir(e), { recursive: true });
  const other = path.join(e.root, "o.md"); writeFileSync(other, "secret");
  try { symlinkSync(other, path.join(dir(e), "ln.md")); } catch { return t.skip("symlink not permitted"); }
  assert.equal((await e.call("GET", `${U}/ln`, e.k.admin)).status, 422);
  assert.equal((await e.call("PUT", `${U}/ln`, e.k.admin, { content: "y" })).status, 422);
  assert.equal((await e.call("GET", U, e.k.admin)).status, 422);
  assert.equal(readFileSync(other, "utf8"), "secret");
});

test("I1: create:true는 같은 이름이 있으면 409이고 기존 내용은 그대로, 없으면 생성", async () => {
  const e = await setup();
  assert.equal((await e.call("PUT", `${U}/review`, e.k.admin, { content: "old", create: true })).status, 200);
  assert.equal((await e.call("PUT", `${U}/review`, e.k.admin, { content: "new", create: true })).status, 409);
  assert.equal(readFileSync(path.join(dir(e), "review.md"), "utf8"), "old");
  assert.equal((await e.call("PUT", `${U}/review`, e.k.admin, { content: "new" })).status, 200); // plain PUT replaces
  assert.equal(readFileSync(path.join(dir(e), "review.md"), "utf8"), "new");
});

test("M3: 예약 이름의 손으로 만든 파일은 목록에 나오지 않음", async () => {
  const e = await setup();
  mkdirSync(dir(e), { recursive: true });
  writeFileSync(path.join(dir(e), "model.md"), "x"); writeFileSync(path.join(dir(e), "ok.md"), "y");
  assert.deepEqual((await e.call("GET", U, e.k.admin)).json.map((x: any) => x.name), ["ok"]);
});
