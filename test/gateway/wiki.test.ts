import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import http from "node:http";
import type net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { buildGateway } from "../../src/gateway/http.ts";
import { KeyStore } from "../../src/gateway/keys.ts";
import { UserStore } from "../../src/gateway/users.ts";
import { paths } from "../../src/shared/paths.ts";

const dirs: string[] = [];
const closers: (() => Promise<unknown>)[] = [];
after(async () => {
  for (const c of closers) await c();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

async function mk() {
  const root = mkdtempSync(path.join(tmpdir(), "wiki-api-"));
  dirs.push(root);
  const p = paths(path.join(root, "nfs"), path.join(root, "logs"));
  const keys = new KeyStore(path.join(p.authDir, "keys.json"));
  const users = new UserStore(path.join(p.authDir, "users.json"), ["root"]);
  const gw = buildGateway({ nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), internalToken: "t", keys, users });
  await gw.listen({ port: 0, host: "127.0.0.1" });
  closers.push(() => gw.close());
  const port = (gw.server.address() as net.AddressInfo).port;
  const user = (await keys.issue({ subject: "bob", profiles: ["p1"] })).key;
  // Raw path: the client must not normalize "..".
  const get = (url: string, key: string | null = user) => new Promise<{ status: number; json: any; text: string }>((res, rej) => {
    const r = http.request({ host: "127.0.0.1", port, method: "GET", path: url, headers: key ? { authorization: `Bearer ${key}` } : {} }, (m) => {
      let text = "";
      m.setEncoding("utf8").on("data", (c) => (text += c)).on("end", () => { let json: any; try { json = JSON.parse(text); } catch {} res({ status: m.statusCode!, json, text }); });
    });
    r.on("error", rej); r.end();
  });
  const wiki = path.join(p.lotOut("L1"), "wiki");
  mkdirSync(path.join(wiki, "issues"), { recursive: true });
  return { root, p, get, wiki };
}

test("위키 목록: 제목은 첫 # 머리글, 없으면 파일 이름. .md 아닌 파일·한글 이름은 빠짐", async () => {
  const e = await mk();
  writeFileSync(path.join(e.wiki, "index.md"), "앞줄\n# 목차  \n본문");
  writeFileSync(path.join(e.wiki, "issues", "vacuum-leak.md"), "제목 없음");
  writeFileSync(path.join(e.wiki, "x.txt"), "x");
  writeFileSync(path.join(e.wiki, "이슈.md"), "# x");
  utimesSync(path.join(e.wiki, "index.md"), new Date("2026-01-02T03:04:05Z"), new Date("2026-01-02T03:04:05Z"));
  const r = await e.get("/v1/lots/L1/wiki");
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { pages: [
    { path: "index.md", title: "목차", bytes: Buffer.byteLength("앞줄\n# 목차  \n본문"), updatedAt: "2026-01-02T03:04:05.000Z" },
    { path: "issues/vacuum-leak.md", title: "vacuum-leak", bytes: Buffer.byteLength("제목 없음"), updatedAt: r.json.pages[1].updatedAt },
  ] });
  writeFileSync(path.join(e.wiki, "overview.md"), "﻿# 개요\n본문"); // BOM으로 시작해도 첫 줄 머리글이 제목
  assert.equal((await e.get("/v1/lots/L1/wiki")).json.pages.find((x: any) => x.path === "overview.md").title, "개요");
  writeFileSync(path.join(e.wiki, "issues", "leak.md"), "---\ntype: issue\ntitle: 진공 누설 (머리)\n---\n# 진공 누설\n"); // 머리의 title이 먼저
  writeFileSync(path.join(e.wiki, "issues", "plain.md"), "---\ntype: issue\n---\n# 머리 다음 제목\n");
  const titles = Object.fromEntries((await e.get("/v1/lots/L1/wiki")).json.pages.map((x: any) => [x.path, x.title]));
  assert.equal(titles["issues/leak.md"], "진공 누설 (머리)");
  assert.equal(titles["issues/plain.md"], "머리 다음 제목");
  assert.deepEqual((await e.get("/v1/lots/L9/wiki")).json, { pages: [] }); // 위키가 아직 없는 lot
  assert.equal((await e.get("/v1/lots/a..b/wiki")).status, 400);
  assert.equal((await e.get("/v1/lots/L1/wiki", null)).status, 401);
});

test("위키 본문: 경로 검사, .md만, 없으면 404, 1MB 상한", async () => {
  const e = await mk();
  writeFileSync(path.join(e.wiki, "issues", "a.md"), "# A\n본문");
  writeFileSync(path.join(e.wiki, "x.txt"), "x");
  writeFileSync(path.join(e.p.lotOut("L1"), "state.json"), "{}");
  const r = await e.get("/v1/lots/L1/wiki/issues/a.md");
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { path: "issues/a.md", content: "# A\n본문" });
  for (const bad of ["/v1/lots/L1/wiki/x.txt", "/v1/lots/L1/wiki/../state.json", "/v1/lots/L1/wiki/..%2fstate.json", "/v1/lots/L1/wiki/%2e%2e/x.md",
    "/v1/lots/L1/wiki/issues/../issues/a.md", "/v1/lots/L1/wiki/issues%5ca.md", "/v1/lots/L1/wiki/", "/v1/lots/L1/wiki/a//b.md", "/v1/lots/a..b/wiki/index.md"]) {
    assert.equal((await e.get(bad)).status, 400, bad);
  }
  assert.equal((await e.get("/v1/lots/L1/wiki/none.md")).status, 404);
  assert.equal((await e.get("/v1/lots/L1/wiki/none/a.md")).status, 404);
  assert.equal((await e.get("/v1/lots/L9/wiki/index.md")).status, 404);
  mkdirSync(path.join(e.wiki, "dir.md"));
  assert.equal((await e.get("/v1/lots/L1/wiki/dir.md")).status, 404);
  writeFileSync(path.join(e.wiki, "big.md"), "x".repeat(1024 * 1024 + 1));
  assert.equal((await e.get("/v1/lots/L1/wiki/big.md")).status, 413);
  assert.equal((await e.get("/v1/lots/L1/wiki/issues/a.md", null)).status, 401);
});

test("위키 본문: 심볼릭 링크(파일·폴더)는 따라가지 않음", async (t) => {
  const e = await mk();
  const outside = path.join(e.root, "outside");
  mkdirSync(outside);
  writeFileSync(path.join(outside, "secret.md"), "SECRET");
  try {
    symlinkSync(outside, path.join(e.wiki, "linkdir"), process.platform === "win32" ? "junction" : "dir");
  } catch {
    return t.skip("symlink를 만들 수 없는 환경");
  }
  const r = await e.get("/v1/lots/L1/wiki/linkdir/secret.md");
  assert.equal(r.status, 404);
  assert.ok(!r.text.includes("SECRET"));
  assert.ok(!(await e.get("/v1/lots/L1/wiki")).text.includes("secret"));
  try {
    symlinkSync(path.join(outside, "secret.md"), path.join(e.wiki, "link.md"), "file");
  } catch {
    return; // file symlinks need a privilege on Windows
  }
  assert.equal((await e.get("/v1/lots/L1/wiki/link.md")).status, 404);
});
