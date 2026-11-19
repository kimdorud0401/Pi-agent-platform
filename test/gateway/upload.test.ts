import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { mkEnv } from "./env.ts";

const b64 = (s: string) => Buffer.from(s).toString("base64");

test("upload: 남의 세션 403, 올린 파일 경로가 메시지 끝에 붙음, 에이전트 서버 본문에는 files 없음, 감사 기록", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const aid = (await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" })).json.id;
  const files = `/v1/sessions/p1/${aid}/files`;
  assert.equal((await e.call("POST", files, e.k.bob, { name: "a.txt", content: b64("x") })).status, 403);
  const up = await e.call("POST", files, e.k.alice, { name: "로그 1.txt", content: b64("hello") });
  assert.equal(up.status, 200, up.text);
  assert.deepEqual(up.json, { name: "로그_1.txt", bytes: 5 });
  const r = await e.call("POST", `/v1/sessions/p1/${aid}/messages`, e.k.alice, { message: "읽어 줘", files: [up.json.name] });
  assert.equal(r.status, 200, r.text);
  const abs = path.join(path.resolve(e.p.sessionDir("p1", aid)), "uploads", "로그_1.txt");
  assert.equal(r.json.text, `echo: 읽어 줘\n\n[첨부 파일]\n${abs}`); // fake Pi echoes the prompt it got
  const meta = (await e.call("GET", `/v1/sessions?profile=p1`, e.k.alice)).json.find((m: any) => m.id === aid);
  assert.equal(meta.name, "읽어 줘");
  assert.ok((await e.auditLines()).some((l: any) => l.event === "upload" && l.subject === "alice" && l.id === aid && l.status === 200));
  // bob cannot attach alice's file to his own session by name either: names resolve inside his own session
  const bid = (await e.call("POST", "/v1/sessions", e.k.bob, { profile: "p1" })).json.id;
  assert.equal((await e.call("POST", `/v1/sessions/p1/${bid}/messages`, e.k.bob, { message: "x", files: ["로그_1.txt"] })).status, 400);
});

test("upload: 없는 파일 400, ../x는 uploads 안의 이름으로 바뀜, 폴더·링크는 첨부 안 됨, 11개 400", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const aid = (await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" })).json.id;
  const msg = (files: string[]) => e.call("POST", `/v1/sessions/p1/${aid}/messages`, e.k.alice, { message: "x", files });
  assert.equal((await msg(["none.txt"])).status, 400); // no uploads folder yet
  // a file next to uploads/ (meta.json) and one outside the session must stay out of reach
  writeFileSync(path.join(e.p.sessionDir("p1", aid), "secret.txt"), "s");
  await e.call("POST", `/v1/sessions/p1/${aid}/files`, e.k.alice, { name: "ok.txt", content: b64("x") });
  for (const f of ["../secret.txt", "../meta.json", "..\\meta.json", "none.txt"]) {
    const r = await msg([f]);
    assert.equal(r.status, 400, f);
    assert.match(r.json.error, /^attached file not found: [^/\\]+$/, f);
  }
  mkdirSync(path.join(e.p.sessionDir("p1", aid), "uploads", "dir"));
  assert.equal((await msg(["dir"])).status, 400);
  symlinkSync(e.p.sessionDir("p1", aid), path.join(e.p.sessionDir("p1", aid), "uploads", "link"), "junction");
  assert.equal((await msg(["link"])).status, 400);
  assert.equal((await msg(Array(11).fill("ok.txt"))).status, 400);
  assert.equal((await msg(["ok.txt", "ok.txt"])).status, 200);
});

test("upload: 크기·종류 오류는 에이전트 서버 코드 그대로, 8 MiB 넘는 본문은 413", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const aid = (await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" })).json.id;
  const files = `/v1/sessions/p1/${aid}/files`;
  const nul = await e.call("POST", files, e.k.alice, { name: "a.bin", content: Buffer.from([1, 0]).toString("base64") });
  assert.equal(nul.status, 415);
  assert.equal(nul.json.error, "text files only");
  assert.equal((await e.call("POST", files, e.k.alice, { name: "big.txt", content: Buffer.alloc(5 * 1024 * 1024 + 1, 65).toString("base64") })).status, 413);
  // inject: over a socket the server answers 413 and closes while the client is still writing
  const huge = await e.gw.inject({ method: "POST", url: files, headers: { authorization: `Bearer ${e.k.alice}` }, payload: { name: "huge.txt", content: "A".repeat(9 * 1024 * 1024) } });
  assert.equal(huge.statusCode, 413);
});
