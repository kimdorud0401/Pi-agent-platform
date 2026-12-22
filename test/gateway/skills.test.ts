import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { paths } from "../../src/shared/paths.ts";
import { checkSkillFiles, dropSkillCopies, isScript, parseSkillMd, rmTree, seedDefaultSkills } from "../../src/gateway/skills.ts";
import { addProfile, asUser, dirs, mkEnv } from "./env.ts";

type Env = Awaited<ReturnType<typeof mkEnv>>;
const md = (name: string, desc = "Does a thing") => `---\nname: ${name}\ndescription: ${desc}\n---\n# Body\n`;
const f = (p: string, text: string | Buffer) => ({ path: p, content: Buffer.from(text).toString("base64") });
const body = (name: string, more: { path: string; content: string }[] = [], skillMd = md(name)) => ({ files: [f("SKILL.md", skillMd), ...more] });
const U = "/v1/admin/skills";
const setup = async () => { const e = await mkEnv(); addProfile(e, "m", { runtimeVersion: "1.5.2" }); return e; };
const lib = (e: Env) => e.p.skillLibrary;
const snapshot = (e: Env) => (existsSync(lib(e)) ? readdirSync(lib(e), { recursive: true }).map((x) => String(x).split("\\").join("/")).sort().join("|") : "");
const pjOf = (e: Env) => JSON.parse(readFileSync(path.join(e.p.profileDir("m"), "profile.json"), "utf8"));

test("parseSkillMd: 따옴표, CRLF, BOM, 닫는 줄 없음, 여러 줄 값", () => {
  assert.deepEqual(parseSkillMd("---\nname: \"a-b\"\ndescription: 'x y'\nother: 1\n---\n"), { ok: true, name: "a-b", description: "x y" });
  assert.equal(parseSkillMd("﻿---\r\nname: a\r\ndescription: d\r\n---\r\n").ok, true);
  assert.equal(parseSkillMd("---\nname: a\ndescription: d\n").ok, false);
  assert.equal(parseSkillMd("name: a\n").ok, false);
  assert.equal(parseSkillMd("---\nname: a\ndescription: >\n  long\n---\n").ok, false);
  assert.equal(parseSkillMd("---\nname: a\ndescription: |\n  long\n---\n").ok, false);
  assert.equal(parseSkillMd("---\nname: a\n  description: nested\n---\n").ok, false);
});

test("업로드: 목록·상세, 다시 올리면 통째로 교체", async () => {
  const e = await setup();
  assert.deepEqual((await e.call("GET", U, e.k.admin)).json, []);
  const r = await e.call("PUT", `${U}/my-skill`, e.k.admin, body("my-skill", [f("scripts/run.sh", "echo hi"), f("ref/a.md", "A")]));
  assert.equal(r.status, 200); assert.equal(r.json.created, true);
  const l = (await e.call("GET", U, e.k.admin)).json;
  assert.equal(l.length, 1);
  assert.deepEqual([l[0].name, l[0].description, l[0].files, l[0].valid, l[0].usedBy], ["my-skill", "Does a thing", 3, true, []]);
  const d = (await e.call("GET", `${U}/my-skill`, e.k.admin)).json;
  assert.deepEqual(d.files.map((x: any) => x.path).sort(), ["SKILL.md", "ref/a.md", "scripts/run.sh"]);
  assert.match(d.skillMd, /# Body/);
  const r2 = await e.call("PUT", `${U}/my-skill`, e.k.admin, body("my-skill", [f("new.txt", "n")]));
  assert.equal(r2.json.created, false);
  assert.equal(snapshot(e), "my-skill|my-skill/SKILL.md|my-skill/new.txt");
  assert.equal((await e.call("GET", `${U}/none`, e.k.admin)).status, 404);
  assert.equal((await e.call("GET", U, e.k.alice)).status, 403);
  assert.ok((await e.auditLines()).some((x) => x.method === "PUT" && x.target === "my-skill"));
});

test("경로 검증: ../x, 절대 경로, 역슬래시, a//b, 대소문자 중복, SKILL.md 없음 → 400, 보관함 불변", async () => {
  const e = await setup();
  await e.call("PUT", `${U}/ok`, e.k.admin, body("ok"));
  const before = snapshot(e);
  const bads = [
    [f("../x", "x")], [f("/abs", "x")], [f("a\\b", "x")], [f("a//b", "x")], [f("C:x", "x")],
    [f("A.txt", "1"), f("a.txt", "2")], [f("d", "1"), f("d/e", "2")], [f("nul.txt", "x")], [f("x.", "x")], [f("./x", "x")],
  ];
  for (const more of bads) assert.equal((await e.call("PUT", `${U}/ok`, e.k.admin, body("ok", more))).status, 400, more[0]!.path);
  assert.equal((await e.call("PUT", `${U}/ok`, e.k.admin, { files: [f("readme.md", "x")] })).status, 400);
  assert.equal((await e.call("PUT", `${U}/ok`, e.k.admin, { files: [f("SKILL.md", md("ok")), f("skill.md", "x")] })).status, 400);
  assert.equal(snapshot(e), before);
  assert.equal((await e.call("PUT", `${U}/Bad_Name`, e.k.admin, body("ok"))).status, 400);
});

test("크기 검증: 2001개·잘못된 base64 → 400, 본문 70MiB 초과 413", async () => {
  const e = await setup();
  const many = Array.from({ length: 2000 }, (_, i) => f(`f${i}`, "x"));
  assert.equal((await e.call("PUT", `${U}/s`, e.k.admin, body("s", many))).status, 400); // 2001 with SKILL.md
  assert.equal((await e.call("PUT", `${U}/s`, e.k.admin, body("s", [{ path: "a", content: "!!!!" }]))).status, 400);
  assert.equal((await e.call("PUT", `${U}/s`, e.k.admin, body("s", [{ path: "a", content: "abc" }]))).status, 400);
  assert.equal(snapshot(e), "");
  assert.equal((await e.call("PUT", `${U}/s`, e.k.admin, body("s", [f("a", Buffer.alloc(3 * 1_048_576)), f("b", Buffer.alloc(900_000))]))).status, 200); // >4 MiB body (the old limit) passes the route limit
  // inject: over a socket the server answers 413 from content-length and closes while the client is still writing
  const big = await e.gw.inject({ method: "PUT", url: `${U}/s`, headers: { authorization: `Bearer ${e.k.admin}` }, payload: { files: [{ path: "SKILL.md", content: "A".repeat(73_400_400) }] } });
  assert.equal(big.statusCode, 413);
});

test("SKILL.md 머리말: name·description 없음, 이름 불일치, 연속 하이픈, 1025자, 여러 줄 → 400", async () => {
  const e = await setup();
  const cases = [
    "---\ndescription: d\n---\n", "---\nname: s\n---\n", md("other"), md("s--s"), md("s", "x".repeat(1025)), "---\nname: s\ndescription: |\n  a\n---\n", "no front matter",
  ];
  for (const c of cases) assert.equal((await e.call("PUT", `${U}/s`, e.k.admin, body("s", [], c))).status, 400, c.slice(0, 30));
  assert.equal((await e.call("PUT", `${U}/s--s`, e.k.admin, body("s--s"))).status, 400);
  assert.equal((await e.call("PUT", `${U}/s`, e.k.admin, body("s", [], md("s", "x".repeat(1024))))).status, 200);
  assert.throws(() => checkSkillFiles("s", []), /1~2000/);
});

test("프로파일 선택: 복사하지 않고 profile.json에 이름만 적는다, 해제하면 칸이 빠진다", async () => {
  const e = await setup();
  await e.call("PUT", `${U}/one`, e.k.admin, body("one", [f("s/x.sh", "x")]));
  const sk = path.join(e.p.profileDir("m"), "agent", "skills");
  mkdirSync(path.join(sk, "mine"), { recursive: true }); writeFileSync(path.join(sk, "mine", "SKILL.md"), "hand");
  const P = "/v1/admin/profiles/m/skills";
  assert.equal((await e.call("PUT", P, e.k.admin, { skills: ["nope"] })).status, 400);
  assert.equal((await e.call("PUT", P, e.k.admin, { skills: ["one"] })).status, 200);
  assert.deepEqual(pjOf(e).skills, ["one"]);
  assert.equal(existsSync(path.join(sk, "one")), false);
  const g = (await e.call("GET", "/v1/admin/profiles/m", e.k.admin)).json;
  assert.deepEqual([g.skills, g.localSkills], [["one"], ["mine"]]);
  assert.deepEqual((await e.call("GET", U, e.k.admin)).json.find((x: any) => x.name === "one").usedBy, ["m"]);
  assert.equal((await e.call("PUT", P, e.k.admin, { skills: [] })).status, 200);
  assert.equal("skills" in pjOf(e), false);
  assert.equal(readFileSync(path.join(sk, "mine", "SKILL.md"), "utf8"), "hand");
});

test("프로파일 선택: 손으로 둔 같은 이름의 폴더가 있으면 새 배정은 409, 폴더는 그대로", async () => {
  const e = await setup();
  await e.call("PUT", `${U}/one`, e.k.admin, body("one"));
  const own = path.join(e.p.profileDir("m"), "agent", "skills", "one");
  mkdirSync(own, { recursive: true }); writeFileSync(path.join(own, "SKILL.md"), "hand");
  const r = await e.call("PUT", "/v1/admin/profiles/m/skills", e.k.admin, { skills: ["one"] });
  assert.deepEqual([r.status, r.json.error], [409, "agent/skills/one already exists and is not from the library"]);
  assert.equal(readFileSync(path.join(own, "SKILL.md"), "utf8"), "hand");
  assert.equal("skills" in pjOf(e), false);
});

test("프로파일 선택: 남은 사본은 저장할 때 지워지고(바뀐 것이 없어도), 손으로 둔 다른 폴더는 남는다", async () => {
  const e = await setup();
  await e.call("PUT", `${U}/s1`, e.k.admin, body("s1"));
  await e.call("PUT", `${U}/s2`, e.k.admin, body("s2"));
  const dir = e.p.profileDir("m"), sk = path.join(dir, "agent", "skills");
  writeFileSync(path.join(dir, "profile.json"), JSON.stringify({ ...pjOf(e), skills: ["s1", "s2"] }));
  for (const n of ["s1", "s2", "local"]) { mkdirSync(path.join(sk, n, "d"), { recursive: true }); writeFileSync(path.join(sk, n, "SKILL.md"), md(n)); }
  const P = "/v1/admin/profiles/m/skills";
  assert.equal((await e.call("PUT", P, e.k.admin, { skills: ["s1"] })).status, 200);
  assert.deepEqual(readdirSync(sk), ["local"]);
  assert.deepEqual(pjOf(e).skills, ["s1"]);
  mkdirSync(path.join(sk, "s1")); // an older gateway copied it again
  assert.equal((await e.call("PUT", P, e.k.admin, { skills: ["s1"] })).status, 200);
  assert.deepEqual(readdirSync(sk), ["local"]);
});

test("프로파일 선택: 남은 사본을 지우지 못하면 profile.json은 그대로다", { skip: process.platform === "win32" && "a read-only parent does not stop removal on Windows" }, async () => {
  const e = await setup();
  await e.call("PUT", `${U}/s1`, e.k.admin, body("s1"));
  const dir = e.p.profileDir("m"), sk = path.join(dir, "agent", "skills");
  writeFileSync(path.join(dir, "profile.json"), JSON.stringify({ ...pjOf(e), skills: ["s1"] }));
  mkdirSync(path.join(sk, "s1"), { recursive: true }); writeFileSync(path.join(sk, "s1", "SKILL.md"), md("s1"));
  const drop = () => e.call("PUT", "/v1/admin/profiles/m/skills", e.k.admin, { skills: [] });
  await asUser(e.root, async () => {
    chmodSync(sk, 0o555);
    try {
      const r = await drop();
      assert.ok(r.status >= 500, r.text);
      assert.deepEqual(pjOf(e).skills, ["s1"]);
    } finally { chmodSync(sk, 0o755); }
    assert.equal((await drop()).status, 200); // the folder's mode was what stopped it
  });
});

test("프로파일 선택: 읽기 전용인 남은 사본(폴더 0o555)도 지워진다", async () => {
  const e = await setup();
  await e.call("PUT", `${U}/s1`, e.k.admin, body("s1"));
  const dir = e.p.profileDir("m"), copy = path.join(dir, "agent", "skills", "s1");
  writeFileSync(path.join(dir, "profile.json"), JSON.stringify({ ...pjOf(e), skills: ["s1"] }));
  mkdirSync(path.join(copy, "scripts"), { recursive: true });
  writeFileSync(path.join(copy, "SKILL.md"), md("s1")); writeFileSync(path.join(copy, "scripts", "a.sh"), "x");
  for (const x of [path.join(copy, "scripts", "a.sh"), path.join(copy, "SKILL.md")]) chmodSync(x, 0o444);
  for (const x of [path.join(copy, "scripts"), copy]) chmodSync(x, 0o555);
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m/skills", e.k.admin, { skills: ["s1"] })).status, 200);
  assert.equal(existsSync(copy), false);
});

test("프로파일 선택: 남은 사본 자리가 링크이면 링크만 지우고 가리키는 폴더는 그대로다", async (t) => {
  const e = await setup();
  await e.call("PUT", `${U}/s1`, e.k.admin, body("s1"));
  const dir = e.p.profileDir("m"), sk = path.join(dir, "agent", "skills");
  const out = path.join(e.root, "outside");
  mkdirSync(out, { recursive: true }); writeFileSync(path.join(out, "keep.txt"), "k");
  mkdirSync(sk, { recursive: true });
  try { symlinkSync(out, path.join(sk, "s1"), "junction"); } catch { t.skip("symlink not permitted"); return; }
  writeFileSync(path.join(dir, "profile.json"), JSON.stringify({ ...pjOf(e), skills: ["s1"] }));
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m/skills", e.k.admin, { skills: ["s1"] })).status, 200);
  assert.equal(existsSync(path.join(sk, "s1")), false);
  assert.equal(readFileSync(path.join(out, "keep.txt"), "utf8"), "k");
});

test("프로파일 선택: agent 폴더가 다른 프로파일 agent로의 링크이면 그쪽 폴더는 지우지 않고 저장은 성공한다", async (t) => {
  const e = await setup();
  await e.call("PUT", `${U}/s1`, e.k.admin, body("s1"));
  const dir = e.p.profileDir("m"), other = path.join(e.root, "other-agent");
  mkdirSync(path.join(other, "skills", "s1"), { recursive: true }); writeFileSync(path.join(other, "skills", "s1", "hand.txt"), "k");
  rmSync(path.join(dir, "agent"), { recursive: true, force: true });
  try { symlinkSync(other, path.join(dir, "agent"), "junction"); } catch { t.skip("symlink not permitted"); return; }
  writeFileSync(path.join(dir, "profile.json"), JSON.stringify({ ...pjOf(e), skills: ["s1"] }));
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m/skills", e.k.admin, { skills: [] })).status, 200);
  assert.equal(readFileSync(path.join(other, "skills", "s1", "hand.txt"), "utf8"), "k");
  assert.deepEqual(pjOf(e).skills, undefined);
});

test("서로 다른 선택 두 개를 동시에 저장하면 하나만 성공하고 아무것도 복사하지 않는다", async () => {
  const e = await setup();
  await e.call("PUT", `${U}/one`, e.k.admin, body("one"));
  await e.call("PUT", `${U}/two`, e.k.admin, body("two"));
  const P = "/v1/admin/profiles/m/skills";
  const rs = await Promise.all([e.call("PUT", P, e.k.admin, { skills: ["one"] }), e.call("PUT", P, e.k.admin, { skills: ["two"] })]);
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409]);
  assert.match(rs.find((r) => r.status === 409)!.json.error, /changed meanwhile/);
  assert.equal(pjOf(e).skills.length, 1);
  const sk = path.join(e.p.profileDir("m"), "agent", "skills");
  assert.deepEqual(existsSync(sk) ? readdirSync(sk) : [], []);
});

test("다시 올려도 프로파일은 건드리지 않고 응답은 {ok, created}, 쓰이는 스킬 삭제는 409", async () => {
  const e = await setup();
  await e.call("PUT", `${U}/one`, e.k.admin, body("one", [f("a.txt", "v1")]));
  await e.call("PUT", "/v1/admin/profiles/m/skills", e.k.admin, { skills: ["one"] });
  const before = readdirSync(e.p.profileDir("m"), { recursive: true }).sort();
  const r = await e.call("PUT", `${U}/one`, e.k.admin, body("one", [f("b.txt", "v2")]));
  assert.deepEqual(r.json, { ok: true, created: false });
  assert.deepEqual(readdirSync(e.p.profileDir("m"), { recursive: true }).sort(), before);
  const d = await e.call("DELETE", `${U}/one`, e.k.admin);
  assert.deepEqual([d.status, d.json.usedBy], [409, ["m"]]);
  await e.call("PUT", "/v1/admin/profiles/m/skills", e.k.admin, { skills: [] });
  assert.equal((await e.call("DELETE", `${U}/one`, e.k.admin)).status, 204);
  assert.equal((await e.call("DELETE", `${U}/one`, e.k.admin)).status, 404);
});

test("손으로 둔 잘못된 폴더는 valid:false, 선택 불가; 1.5 미만 422; 비관리자 403", async () => {
  const e = await setup();
  mkdirSync(path.join(lib(e), "broken"), { recursive: true });
  writeFileSync(path.join(lib(e), "broken", "SKILL.md"), "nothing");
  mkdirSync(path.join(lib(e), ".incoming-x"), { recursive: true });
  const l = (await e.call("GET", U, e.k.admin)).json;
  assert.deepEqual(l.map((x: any) => [x.name, x.valid]), [["broken", false]]);
  assert.ok(l[0].error);
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m/skills", e.k.admin, { skills: ["broken"] })).status, 400);
  await e.call("PUT", `${U}/good`, e.k.admin, body("good"));
  addProfile(e, "old", { runtimeVersion: "1.4.0" });
  assert.equal((await e.call("PUT", "/v1/admin/profiles/old/skills", e.k.admin, { skills: ["good"] })).status, 422);
  assert.equal((await e.call("PUT", "/v1/admin/profiles/old/skills", e.k.admin, { skills: [] })).status, 200);
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m/skills", e.k.alice, { skills: [] })).status, 403);
  assert.equal((await e.call("PUT", `${U}/x`, e.k.alice, body("x"))).status, 403);
});

test("I2: profile.json의 잘못된 스킬 이름은 파일시스템에 닿지 않는다", async () => {
  const e = await setup();
  const dir = e.p.profileDir("m");
  const before = readdirSync(path.join(dir, "agent")).sort();
  await assert.rejects(dropSkillCopies(dir, [".."]), /invalid skill name/);
  await assert.rejects(dropSkillCopies(dir, ["../auth"]), /invalid skill name/);
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m/skills", e.k.admin, { skills: ["../auth"] })).status, 400); // a bad new name
  assert.deepEqual(readdirSync(path.join(dir, "agent")).sort(), before);
  // raw editor and routes: a bad name in skills is refused or ignored
  const pj = pjOf(e);
  const r = await e.call("PUT", "/v1/admin/profiles/m", e.k.admin, { profileJson: { ...pj, skills: [".."] } });
  assert.equal(r.status, 422, r.text);
  assert.match(r.json.error, /skills must be library skill names/);
  writeFileSync(path.join(dir, "profile.json"), JSON.stringify({ ...pj, skills: [".."] }));
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m/skills", e.k.admin, { skills: [] })).status, 200);
  assert.deepEqual(readdirSync(path.join(dir, "agent")).filter((x) => x !== "skills").sort(), before.filter((x) => x !== "skills"));
  await e.call("PUT", `${U}/good`, e.k.admin, body("good"));
  writeFileSync(path.join(dir, "profile.json"), JSON.stringify({ ...pj, skills: ["good", "../auth"] }));
  const up = await e.call("PUT", `${U}/good`, e.k.admin, body("good"));
  assert.equal(up.status, 200);
  assert.equal(existsSync(path.join(dir, "agent", "auth")), false);
});

test("I3: Pi의 YAML 파서가 거부하는 머리말을 거부 (Pi 1.5.2로 확인한 사례)", () => {
  const h = (d: string, extra = "") => `---\nname: a\n${extra}description: ${d}\n---\nx`;
  for (const d of ["Use when: reading PDFs", '"abc', '"x" y', "@foo", "`x`", "*ref", "abc # note", "[x, y]", "{a: b}"]) assert.equal(parseSkillMd(h(d)).ok, false, d);
  assert.equal(parseSkillMd(h("d", "name: b\n")).ok, false, "duplicate key");
  assert.equal(parseSkillMd(h("d")).ok, true);
  assert.equal(parseSkillMd("---\nname: a\ndescription: d\n  more: x\n---\nx").ok, false, "indented after scalar");
  assert.deepEqual(parseSkillMd(h("'it''s'")), { ok: true, name: "a", description: "it's" });
  assert.deepEqual(parseSkillMd(h('"Use when: ok"')), { ok: true, name: "a", description: "Use when: ok" });
  assert.equal(parseSkillMd("---\nname: a\ndescription: d\nmetadata:\n  k: v\n---\nx").ok, true, "nested map under an empty key");
});

test("M4/M8/M12: 읽을 수 없는 profile.json이 있으면 삭제 409, 보관함 안 심볼릭 링크는 valid:false", async (t) => {
  const e = await setup();
  await e.call("PUT", `${U}/one`, e.k.admin, body("one"));
  addProfile(e, "broken", { runtimeVersion: "1.5.2" });
  writeFileSync(path.join(e.p.profileDir("broken"), "profile.json"), "{ not json");
  const d = await e.call("DELETE", `${U}/one`, e.k.admin);
  assert.deepEqual([d.status, d.json.skipped], [409, ["broken"]]);
  assert.equal(existsSync(path.join(lib(e), "one")), true);
  // profile.json that fails to read for another reason than "missing" (here EISDIR; on NFS EACCES or EIO) also blocks the delete
  rmSync(path.join(e.p.profileDir("broken"), "profile.json")); mkdirSync(path.join(e.p.profileDir("broken"), "profile.json"));
  const d2 = await e.call("DELETE", `${U}/one`, e.k.admin);
  assert.deepEqual([d2.status, d2.json.skipped], [409, ["broken"]]);
  rmSync(path.join(e.p.profileDir("broken")), { recursive: true });
  mkdirSync(path.join(e.p.profileDir("no-profile-json"))); // a folder without profile.json is not a profile
  await e.call("PUT", `${U}/two`, e.k.admin, body("two"));
  assert.equal((await e.call("DELETE", `${U}/two`, e.k.admin)).status, 204);
  const out = path.join(e.root, "outside"); mkdirSync(out); writeFileSync(path.join(out, "s.txt"), "secret");
  try { symlinkSync(out, path.join(lib(e), "one", "link"), "junction"); } catch { return t.skip("symlink not permitted"); }
  const l = (await e.call("GET", U, e.k.admin)).json.find((x: any) => x.name === "one");
  assert.equal(l.valid, false);
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m/skills", e.k.admin, { skills: ["one"] })).status, 400);
});

// ---- 한도 ----
const MiB = 1_048_576;
const b64 = (n: number) => "A".repeat(Math.floor(n / 3) * 4) + ["", "AA==", "AAA="][n % 3]; // n바이트짜리 올바른 base64
const smd = { path: "SKILL.md", content: Buffer.from("---\nname: s\ndescription: d\n---\n").toString("base64") };
test("한도: 20MiB 파일은 받고 1바이트 넘으면 400", () => {
  assert.ok(checkSkillFiles("s", [smd, { path: "a.bin", content: b64(20 * MiB) }]));
  assert.throws(() => checkSkillFiles("s", [smd, { path: "a.bin", content: b64(20 * MiB + 1) }]), /파일이 20MiB를 넘습니다: a\.bin/);
});
test("한도: 합계 50MiB를 넘으면 400", () => {
  const big = (i: number) => ({ path: `f${i}.bin`, content: b64(18 * MiB) });
  assert.ok(checkSkillFiles("s", [smd, big(1), big(2)]));
  assert.throws(() => checkSkillFiles("s", [smd, big(1), big(2), big(3)]), /합계가 50MiB를 넘습니다/);
});
test("한도: 파일 2000개는 받고 2001개는 400", () => {
  const empty = (n: number) => Array.from({ length: n }, (_, i) => ({ path: `f${i}`, content: "" }));
  assert.ok(checkSkillFiles("s", [smd, ...empty(1999)]));
  assert.throws(() => checkSkillFiles("s", [smd, ...empty(2000)]), /파일은 1~2000개여야 합니다/);
});
test("경로: 깊이 제한이 없고 200자가 한도", () => {
  assert.ok(checkSkillFiles("s", [smd, { path: "a/b/c/d/e/f/g/h/i/j.txt", content: "" }])); // 10단계
  assert.throws(() => checkSkillFiles("s", [smd, { path: `${"a/".repeat(100)}b`, content: "" }]), /경로가 올바르지 않습니다/); // 201자
});

// ---- 기본 스킬 ----
const seedEnv = (defs: Record<string, string | Record<string, string>>) => {
  const root = mkdtempSync(path.join(tmpdir(), "gw-seed-")); dirs.push(root);
  const src = path.join(root, "src-skills");
  mkdirSync(src);
  for (const [n, v] of Object.entries(defs)) {
    if (typeof v === "string") { writeFileSync(path.join(src, n), v); continue; }
    for (const [rel, text] of Object.entries(v)) { mkdirSync(path.dirname(path.join(src, n, rel)), { recursive: true }); writeFileSync(path.join(src, n, rel), text); }
  }
  const warns: string[] = [];
  return { p: paths(root, root), src, warns, run: () => seedDefaultSkills(paths(root, root), src, (m) => warns.push(m)) };
};

test("기본 스킬: 보관함에 없는 것만 올리고, 있는 것은 덮어쓰지 않으며, 지워도 다시 옴", async () => {
  const s = seedEnv({ aa: { "SKILL.md": md("aa"), "ref/x.md": "X" }, "README.md": "not a folder" });
  assert.equal(await s.run(), 1);
  assert.equal(readFileSync(path.join(s.p.skillLibrary, "aa/ref/x.md"), "utf8"), "X");
  assert.deepEqual(readdirSync(s.p.skillLibrary), ["aa"]);
  chmodSync(path.join(s.p.skillLibrary, "aa/SKILL.md"), 0o644); // installed read-only: an admin editing it on NFS makes it writable first
  writeFileSync(path.join(s.p.skillLibrary, "aa/SKILL.md"), md("aa", "edited"));
  assert.equal(await s.run(), 0);
  assert.match(readFileSync(path.join(s.p.skillLibrary, "aa/SKILL.md"), "utf8"), /edited/);
  await rmTree(path.join(s.p.skillLibrary, "aa")); // read-only folders: a plain rm fails for anyone but root
  assert.equal(await s.run(), 1);
  assert.deepEqual(s.warns, []);
});

test("기본 스킬: 검증에 걸린 것은 경고 한 줄과 함께 건너뛰고 나머지는 올림", async () => {
  const s = seedEnv({
    good: { "SKILL.md": md("good") },
    "bad-name": { "SKILL.md": md("other") },
    "no-md": { "a.txt": "x" },
    "Upper": { "SKILL.md": md("Upper") },
    big: { "SKILL.md": md("big"), "b.bin": "x".repeat(20_971_521) },
  });
  assert.equal(await s.run(), 1);
  assert.deepEqual(readdirSync(s.p.skillLibrary), ["good"]);
  assert.equal(s.warns.length, 4);
  assert.ok(s.warns.some((w) => w.includes('"bad-name"') && w.includes("다릅니다")));
  assert.ok(s.warns.some((w) => w.includes('"no-md"') && w.includes("SKILL.md")));
});

test("기본 스킬: 합계 50MiB를 넘는 폴더는 경고와 함께 건너뛴다", async () => {
  const big = "x".repeat(18 * 1_048_576);
  const s = seedEnv({ huge: { "SKILL.md": md("huge"), "a.bin": big, "b.bin": big, "c.bin": big } });
  assert.equal(await s.run(), 0);
  assert.deepEqual(s.warns, ['default skill "huge" skipped: 합계가 50MiB를 넘습니다']);
});

test("기본 스킬: skills 폴더가 없거나 비어 있어도 조용히 0", async () => {
  const s = seedEnv({});
  assert.equal(await s.run(), 0);
  rmSync(s.src, { recursive: true });
  assert.equal(await s.run(), 0);
  assert.deepEqual(s.warns, []);
  assert.equal(existsSync(s.p.skillLibrary), false);
});

test("기본 스킬: 링크(폴더·파일)는 따라가지 않고 경고", async (t) => {
  const s = seedEnv({ real: { "SKILL.md": md("real") }, hasl: { "SKILL.md": md("hasl") } });
  const outside = path.join(s.p.skillLibrary, "..", "outside"); mkdirSync(outside, { recursive: true });
  writeFileSync(path.join(outside, "SKILL.md"), md("lnk"));
  let made = 0;
  try { symlinkSync(outside, path.join(s.src, "lnk"), "junction"); made++; } catch {}
  try { symlinkSync(path.join(outside, "SKILL.md"), path.join(s.src, "hasl", "link.md")); made++; } catch {}
  if (!made) { t.skip("symlink not permitted"); return; }
  await s.run();
  assert.ok(existsSync(path.join(s.p.skillLibrary, "real")) && !existsSync(path.join(s.p.skillLibrary, "lnk")) && !existsSync(path.join(s.p.skillLibrary, "hasl", "link.md")));
  assert.equal(s.warns.length, made);
});

test("기본 스킬: 보관함이 200개로 가득 차면 나머지는 경고하고 건너뜀", async () => {
  const s = seedEnv({ extra: { "SKILL.md": md("extra") } });
  for (let i = 0; i < 200; i++) mkdirSync(path.join(s.p.skillLibrary, `s${i}`), { recursive: true });
  assert.equal(await s.run(), 0);
  assert.equal(existsSync(path.join(s.p.skillLibrary, "extra")), false);
  assert.equal(s.warns.length, 1); assert.match(s.warns[0]!, /extra.*가득/);
});

test("기본 스킬: 두 관문이 동시에 시작해도 한 번만 올라가고 내용이 온전함", async () => {
  const s = seedEnv({ aa: { "SKILL.md": md("aa"), "ref/x.md": "X".repeat(5000) }, bb: { "SKILL.md": md("bb") } });
  const r = await Promise.all([s.run(), s.run(), s.run()]);
  assert.equal(r.reduce((a, b) => a + b, 0), 2);
  assert.deepEqual(s.warns, []);
  assert.deepEqual(readdirSync(s.p.skillLibrary).sort(), ["aa", "bb"]);
  assert.equal(readFileSync(path.join(s.p.skillLibrary, "aa/ref/x.md"), "utf8"), "X".repeat(5000));
});

test("main.ts: 시작하면 skills/의 code-review가 보관함에 들어가고, 고친 뒤 다시 시작해도 그대로", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "gw-boot-seed-")); dirs.push(root);
  const main = path.resolve(import.meta.dirname, "../../src/gateway/main.ts");
  const file = path.join(paths(root, root).skillLibrary, "code-review", "SKILL.md");
  const boot = async () => {
    const port = String(20_000 + Math.floor(Math.random() * 20_000));
    const child = spawn(process.execPath, [main], { env: { PATH: process.env.PATH, NFS_ROOT: root, LOG_ROOT: root, INTERNAL_TOKEN: "t", PORT: port }, stdio: ["ignore", "pipe", "pipe"] });
    let err = ""; child.stderr.on("data", (d) => (err += d)); child.stdout.on("data", () => {});
    for (let i = 0; i < 200 && !(await fetch(`http://127.0.0.1:${port}/healthz`).then(() => true, () => false)); i++) await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 500));
    child.kill(); await new Promise((r) => child.once("exit", r));
    return err;
  };
  assert.match(await boot(), /added 1 default skill\(s\) to the skill library/);
  assert.match(readFileSync(file, "utf8"), /name: code-review/);
  chmodSync(file, 0o644); // installed read-only
  writeFileSync(file, md("code-review", "mine"));
  assert.doesNotMatch(await boot(), /default skill/);
  assert.match(readFileSync(file, "utf8"), /mine/);
});

// ---- 읽기 전용 ----
const posix = process.platform !== "win32";
test("isScript: 확장자와 #!", () => {
  for (const n of ["a.sh", "A.PY", "x/y.mjs", "t.ts", "r.rb", "p.pl", "b.bash", "c.cjs", "j.js"]) assert.equal(isScript(n, Buffer.from("")), true, n);
  assert.equal(isScript("run", Buffer.from("#!/usr/bin/env python3\n")), true);
  for (const n of ["SKILL.md", "data.json", "a.sh.txt", "img.png"]) assert.equal(isScript(n, Buffer.from("x")), false, n);
});

test("올린 스킬은 읽기 전용이고 스크립트는 실행 권한이 있다", async () => {
  const e = await setup();
  assert.equal((await e.call("PUT", `${U}/s`, e.k.admin, body("s", [f("scripts/run.sh", "echo"), f("data/a.json", "{}")]))).status, 200);
  const s = path.join(lib(e), "s");
  await asUser(e.root, () => assert.throws(() => writeFileSync(path.join(s, "SKILL.md"), "x"), /EACCES|EPERM/));
  if (posix) {
    assert.equal(statSync(path.join(s, "SKILL.md")).mode & 0o777, 0o440);
    assert.equal(statSync(path.join(s, "data", "a.json")).mode & 0o777, 0o440);
    assert.equal(statSync(path.join(s, "scripts", "run.sh")).mode & 0o777, 0o550);
    assert.equal(statSync(path.join(s, "scripts")).mode & 0o777, 0o550);
    assert.equal(statSync(s).mode & 0o777, 0o550);
    await asUser(e.root, () => assert.throws(() => writeFileSync(path.join(s, "new.txt"), "x"), /EACCES/)); // Windows creates it (cautions doc)
  }
});

test("읽기 전용 스킬을 다시 올리면 교체되고 .incoming-·.old- 폴더가 남지 않는다", async () => {
  const e = await setup();
  await e.call("PUT", `${U}/s`, e.k.admin, body("s", [f("scripts/run.sh", "echo")]));
  const second = md("s", "Second");
  assert.equal((await e.call("PUT", `${U}/s`, e.k.admin, body("s", [f("scripts/run.sh", "echo 2")], second))).status, 200);
  assert.deepEqual(readdirSync(lib(e)).filter((x) => x.startsWith(".")), []);
  assert.equal(readFileSync(path.join(lib(e), "s", "SKILL.md"), "utf8"), second);
});

test("읽기 전용 스킬을 지울 수 있다", async () => {
  const e = await setup();
  await e.call("PUT", `${U}/s`, e.k.admin, body("s", [f("scripts/run.sh", "echo")]));
  assert.equal((await e.call("DELETE", `${U}/s`, e.k.admin)).status, 204);
  assert.deepEqual(readdirSync(lib(e)), []);
});

test("쓰는 중인 스킬(Windows): 다시 올리기와 삭제는 409이고 스킬은 그대로다", { skip: posix && "Windows only", timeout: 30_000 }, async () => {
  const e = await setup();
  await e.call("PUT", `${U}/s`, e.k.admin, body("s"));
  const s = path.join(lib(e), "s");
  const child = spawn(process.execPath, ["-e", "setTimeout(()=>{},30000)"], { cwd: s, stdio: "ignore" });
  try {
    await new Promise((r) => child.once("spawn", r));
    const r = await e.call("PUT", `${U}/s`, e.k.admin, body("s", [], md("s", "New")));
    assert.deepEqual([r.status, r.json.error], [409, "skill folder is in use; try again"]);
    assert.equal(readFileSync(path.join(s, "SKILL.md"), "utf8"), md("s"));
    assert.deepEqual(readdirSync(lib(e)).filter((x) => x.startsWith(".")), []);
    const d = await e.call("DELETE", `${U}/s`, e.k.admin);
    assert.deepEqual([d.status, d.json.error], [409, "skill folder is in use; try again"]);
    assert.equal(existsSync(s), true);
  } finally { child.kill(); await new Promise((r) => child.once("exit", r)); }
  assert.equal((await e.call("PUT", `${U}/s`, e.k.admin, body("s", [], md("s", "New")))).status, 200);
});

test("한 시간 넘은 읽기 전용 .old- 폴더를 다음 올리기가 치운다", async () => {
  const e = await setup();
  await e.call("PUT", `${U}/s`, e.k.admin, body("s", [f("scripts/run.sh", "echo")]));
  const stale = path.join(lib(e), `.old-${Date.now() - 3_700_000}-x`);
  renameSync(path.join(lib(e), "s"), stale);
  await e.call("PUT", `${U}/t`, e.k.admin, body("t"));
  assert.equal(existsSync(stale), false);
});

test("기본 스킬도 읽기 전용으로 들어간다", async () => {
  const s = seedEnv({ dflt: { "SKILL.md": md("dflt") } });
  assert.equal(await s.run(), 1);
  await asUser(path.dirname(s.src), () => assert.throws(() => writeFileSync(path.join(s.p.skillLibrary, "dflt", "SKILL.md"), "x"), /EACCES|EPERM/));
});
