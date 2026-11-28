import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { checkSkillFiles, parseSkillMd, syncProfileSkills } from "../../src/gateway/skills.ts";
import { addProfile, mkEnv } from "./env.ts";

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

test("경로 검증: ../x, 절대 경로, 역슬래시, a//b, 대소문자 중복, 깊이 7, SKILL.md 없음 → 400, 보관함 불변", async () => {
  const e = await setup();
  await e.call("PUT", `${U}/ok`, e.k.admin, body("ok"));
  const before = snapshot(e);
  const bads = [
    [f("../x", "x")], [f("/abs", "x")], [f("a\\b", "x")], [f("a//b", "x")], [f("C:x", "x")], [f("a/b/c/d/e/f/g", "x")],
    [f("A.txt", "1"), f("a.txt", "2")], [f("d", "1"), f("d/e", "2")], [f("nul.txt", "x")], [f("x.", "x")], [f("./x", "x")],
  ];
  for (const more of bads) assert.equal((await e.call("PUT", `${U}/ok`, e.k.admin, body("ok", more))).status, 400, more[0]!.path);
  assert.equal((await e.call("PUT", `${U}/ok`, e.k.admin, { files: [f("readme.md", "x")] })).status, 400);
  assert.equal((await e.call("PUT", `${U}/ok`, e.k.admin, { files: [f("SKILL.md", md("ok")), f("skill.md", "x")] })).status, 400);
  assert.equal(snapshot(e), before);
  assert.equal((await e.call("PUT", `${U}/Bad_Name`, e.k.admin, body("ok"))).status, 400);
});

test("크기 검증: 51개·1MiB 초과·합계 2MiB 초과·잘못된 base64 → 400, 본문 4MiB 초과 413", async () => {
  const e = await setup();
  const many = Array.from({ length: 50 }, (_, i) => f(`f${i}`, "x"));
  assert.equal((await e.call("PUT", `${U}/s`, e.k.admin, body("s", many))).status, 400); // 51 with SKILL.md
  assert.equal((await e.call("PUT", `${U}/s`, e.k.admin, body("s", [f("big", Buffer.alloc(1_048_577))]))).status, 400);
  assert.equal((await e.call("PUT", `${U}/s`, e.k.admin, body("s", [f("a", Buffer.alloc(1_048_576)), f("b", Buffer.alloc(1_048_576))]))).status, 400);
  assert.equal((await e.call("PUT", `${U}/s`, e.k.admin, body("s", [{ path: "a", content: "!!!!" }]))).status, 400);
  assert.equal((await e.call("PUT", `${U}/s`, e.k.admin, body("s", [{ path: "a", content: "abc" }]))).status, 400);
  assert.equal(snapshot(e), "");
  assert.equal((await e.call("PUT", `${U}/s`, e.k.admin, body("s", [f("a", Buffer.alloc(1_048_576)), f("b", Buffer.alloc(900_000))]))).status, 200); // >1.1 MB body passes the route limit
  // inject: over a socket the server answers 413 from content-length and closes while the client is still writing
  const big = await e.gw.inject({ method: "PUT", url: `${U}/s`, headers: { authorization: `Bearer ${e.k.admin}` }, payload: { files: [f("SKILL.md", "x".repeat(4_300_000))] } });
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
  assert.throws(() => checkSkillFiles("s", []), /1~50/);
});

test("프로파일 선택: 복사, 해제하면 그 폴더만 삭제, 손으로 둔 폴더 유지, 같은 이름이면 409", async () => {
  const e = await setup();
  await e.call("PUT", `${U}/one`, e.k.admin, body("one", [f("s/x.sh", "x")]));
  await e.call("PUT", `${U}/two`, e.k.admin, body("two"));
  const sk = path.join(e.p.profileDir("m"), "agent", "skills");
  mkdirSync(path.join(sk, "mine"), { recursive: true }); writeFileSync(path.join(sk, "mine", "SKILL.md"), "hand");
  mkdirSync(path.join(sk, "two"), { recursive: true });
  const P = "/v1/admin/profiles/m/skills";
  assert.equal((await e.call("PUT", P, e.k.admin, { skills: ["one", "two"] })).status, 409);
  assert.equal(existsSync(path.join(sk, "one")), false, "nothing copied on a 409");
  assert.equal((await e.call("PUT", P, e.k.admin, { skills: ["nope"] })).status, 400);
  assert.equal((await e.call("PUT", P, e.k.admin, { skills: ["one"] })).status, 200);
  assert.equal(readFileSync(path.join(sk, "one", "s", "x.sh"), "utf8"), "x");
  const g = (await e.call("GET", "/v1/admin/profiles/m", e.k.admin)).json;
  assert.deepEqual([g.skills, g.localSkills], [["one"], ["mine", "two"]]);
  assert.deepEqual(pjOf(e).skills, ["one"]);
  assert.deepEqual((await e.call("GET", U, e.k.admin)).json.find((x: any) => x.name === "one").usedBy, ["m"]);
  assert.equal((await e.call("PUT", P, e.k.admin, { skills: [] })).status, 200);
  assert.equal(existsSync(path.join(sk, "one")), false);
  assert.equal(existsSync(path.join(sk, "mine", "SKILL.md")), true);
  assert.equal("skills" in pjOf(e), false);
});

test("갱신하면 사본이 바뀌고 rewritten에 나옴, 쓰이는 스킬 삭제는 409", async () => {
  const e = await setup();
  await e.call("PUT", `${U}/one`, e.k.admin, body("one", [f("a.txt", "v1")]));
  await e.call("PUT", "/v1/admin/profiles/m/skills", e.k.admin, { skills: ["one"] });
  const r = await e.call("PUT", `${U}/one`, e.k.admin, body("one", [f("b.txt", "v2")]));
  assert.deepEqual([r.json.rewritten, r.json.failed], [["m"], []]);
  const copy = path.join(e.p.profileDir("m"), "agent", "skills", "one");
  assert.deepEqual(readdirSync(copy).sort(), ["SKILL.md", "b.txt"]);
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

test("I1: 복사 도중 실패하면 새로 만든 폴더를 지워서 다시 저장하면 성공", async () => {
  const e = await setup();
  await e.call("PUT", `${U}/a`, e.k.admin, body("a"));
  await e.call("PUT", `${U}/b`, e.k.admin, body("b"));
  let n = 0; // 1-2: validation walks, 3: copy of a, 4: copy of b (made to fail)
  const flaky = { ...e.p, get skillLibrary() { return ++n >= 4 ? path.join(e.root, "gone") : e.p.skillLibrary; } } as typeof e.p;
  const dir = e.p.profileDir("m");
  await assert.rejects(syncProfileSkills(dir, flaky, ["a", "b"], []));
  const sk = path.join(dir, "agent", "skills");
  assert.deepEqual(existsSync(sk) ? readdirSync(sk) : [], []);
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m/skills", e.k.admin, { skills: ["a", "b"] })).status, 200);
  assert.deepEqual(readdirSync(sk).sort(), ["a", "b"]);
});

test("I2: profile.json의 잘못된 스킬 이름은 파일시스템에 닿지 않는다", async () => {
  const e = await setup();
  const dir = e.p.profileDir("m");
  const before = readdirSync(path.join(dir, "agent")).sort();
  await assert.rejects(syncProfileSkills(dir, e.p, [], [".."]), /invalid skill name/);
  await assert.rejects(syncProfileSkills(dir, e.p, ["../auth"], []), /invalid skill name/);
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
  const out = path.join(e.root, "outside"); mkdirSync(out); writeFileSync(path.join(out, "s.txt"), "secret");
  try { symlinkSync(out, path.join(lib(e), "one", "link"), "junction"); } catch { return t.skip("symlink not permitted"); }
  const l = (await e.call("GET", U, e.k.admin)).json.find((x: any) => x.name === "one");
  assert.equal(l.valid, false);
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m/skills", e.k.admin, { skills: ["one"] })).status, 400);
});
