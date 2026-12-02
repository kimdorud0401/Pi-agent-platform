import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { readSource, SOURCE, sourceText } from "../../src/gateway/source.ts";
import { createWiki } from "../../src/gateway/wiki.ts";
import { RUN_DIR_MARKERS } from "../../src/shared/extra-paths.ts";
import type { Category } from "../../src/shared/library.ts";
import { paths } from "../../src/shared/paths.ts";
import { addProfile, dirs, mkEnv } from "./env.ts";

type Env = Awaited<ReturnType<typeof mkEnv>>;
const file = (p: string, data: string | Buffer) => { mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, data); };
// Sources live outside the NFS root, under a LIBRARY_ROOTS folder of their own.
async function env(on = true) {
  const srcRoot = mkdtempSync(path.join(tmpdir(), "gw-src-"));
  dirs.push(srcRoot);
  const e = await mkEnv(on ? { libraryRoots: [srcRoot] } : {});
  const cat = (name: string, extra: object = {}) => ({ name, source: path.join(srcRoot, name), description: `${name} 설명`, ...extra });
  mkdirSync(path.dirname(e.p.libraryFile), { recursive: true });
  writeFileSync(e.p.libraryFile, JSON.stringify([cat("raw"), cat("wikied", { wiki: true }), cat("hide", { profiles: ["p2"] }), cat("outside", { source: path.join(e.root, "elsewhere") })]));
  mkdirSync(path.join(e.root, "elsewhere", "a"), { recursive: true });
  const raw = path.join(srcRoot, "raw");
  file(path.join(raw, "a", "readme.txt"), "hello\n세계\n");
  file(path.join(raw, "a", "sub", "deep.log"), "x");
  file(path.join(raw, "b", "z.txt"), "z");
  file(path.join(srcRoot, "wikied", "a", "x.txt"), "x");
  file(path.join(srcRoot, "hide", "a", "x.txt"), "secret");
  return { e, raw, srcRoot };
}
const get = async (e: Env, url: string, key = e.k.alice) => { const r = await e.call("GET", url, key); return [r.status, r.json] as const; };

test("원본 보기: LIBRARY_ROOTS가 없으면 두 경로 모두 404 source view is off, 항목 목록은 전과 같음", async () => {
  const { e } = await env(false);
  for (const url of ["/v1/library/raw/a/files", "/v1/library/raw/a/files/readme.txt", "/v1/library/hide/a/files", "/v1/library/nope/a/files/x", "/v1/library/lot/L1/files", "/v1/library/raw/a/files/..%2f..%2fx"]) {
    assert.deepEqual(await get(e, url), [404, { error: "source view is off" }], url);
  }
  assert.deepEqual(await get(e, "/v1/library/raw/items"), [200, { items: [] }]); // the output folder, as before
});

test("원본 보기: 위키 없는 카테고리의 항목은 원본 폴더, 파일 목록과 글", async () => {
  const { e } = await env();
  const lines: any[] = [];
  (e.gw.log as any).info = (o: any) => lines.push(o);
  assert.deepEqual(await get(e, "/v1/library/raw/items"), [200, { items: [{ name: "a", pages: null, wikiUpdatedAt: null }, { name: "b", pages: null, wikiUpdatedAt: null }] }]);
  const [st, list] = await get(e, "/v1/library/raw/a/files");
  assert.equal(st, 200);
  assert.deepEqual(list.files.map((f: any) => [f.path, f.bytes]), [["readme.txt", Buffer.byteLength("hello\n세계\n")], ["sub/deep.log", 1]]);
  assert.equal(list.truncated, false);
  assert.ok(!Number.isNaN(Date.parse(list.files[0].updatedAt)));
  assert.deepEqual(await get(e, "/v1/library/raw/a/files/readme.txt"), [200, { path: "readme.txt", bytes: 13, content: "hello\n세계\n", truncated: false }]);
  assert.deepEqual((await get(e, "/v1/library/raw/a/files/sub/deep.log"))[1], { path: "sub/deep.log", bytes: 1, content: "x", truncated: false });
  assert.ok(lines.some((l) => l.category === "raw" && l.item === "a" && l.path === "sub/deep.log" && l.status === 200), JSON.stringify(lines));
  assert.deepEqual(await get(e, "/v1/library/raw/zz/files"), [200, { files: [], truncated: false }]);
  // a category whose source this gateway's check leaves out lists as empty, reads as missing
  assert.deepEqual(await get(e, "/v1/library/outside/items"), [200, { items: [] }]);
  assert.deepEqual(await get(e, "/v1/library/outside/a/files"), [200, { files: [], truncated: false }]);
  assert.deepEqual(await get(e, "/v1/library/outside/a/files/x"), [404, { error: "file not found" }]);
});

test("원본 보기: 위키가 켜진 카테고리, lot, code, 볼 수 없는 카테고리는 없는 카테고리와 같은 404", async () => {
  const { e } = await env();
  addProfile(e, "p1", { codeRepos: ["repoA"] });
  for (const c of ["wikied", "lot", "code", "hide", "nope", "a..b"]) {
    for (const url of [`/v1/library/${c}/a/files`, `/v1/library/${c}/a/files/x.txt`]) assert.deepEqual(await get(e, url), [404, { error: "category not found" }], url);
  }
  assert.equal((await get(e, "/v1/library/hide/a/files/x.txt", e.k.admin))[1].content, "secret"); // an admin sees every category
  assert.deepEqual((await get(e, "/v1/library/wikied/items"))[1], { items: [] }); // a wiki-on category still lists its wiki output
});

test("원본 보기: 경로 검사(.., 절대 경로, 역슬래시)와 없는 파일", async () => {
  const { e } = await env();
  for (const p of ["..%2f..%2fx", "%2e%2e/x", "a/../readme.txt", "%2fetc%2fpasswd", "/etc/passwd", "sub%5c..%5cdeep.log", "x%00y", "sub//deep.log", "./readme.txt"]) {
    assert.deepEqual(await get(e, `/v1/library/raw/a/files/${p}`), [400, { error: "invalid file path" }], p);
  }
  assert.deepEqual(await get(e, "/v1/library/raw/../files/x"), [400, { error: "invalid lot name" }]);
  assert.deepEqual(await get(e, "/v1/library/raw/a..b/files"), [400, { error: "invalid lot name" }]);
  for (const p of ["none.txt", "sub", "readme.txt/x"]) assert.deepEqual(await get(e, `/v1/library/raw/a/files/${p}`), [404, { error: "file not found" }], p);
});

test("원본 보기: 심볼릭 링크 파일·폴더·항목은 목록에 없고 읽으면 404", async (t) => {
  const { e, raw, srcRoot } = await env();
  const secret = path.join(srcRoot, "hide", "a");
  try { symlinkSync(secret, path.join(raw, "a", "linkdir"), process.platform === "win32" ? "junction" : "dir"); symlinkSync(secret, path.join(raw, "linkitem"), process.platform === "win32" ? "junction" : "dir"); } catch { return t.skip("symlink를 만들 수 없는 환경"); }
  let fileLink = true;
  try { symlinkSync(path.join(secret, "x.txt"), path.join(raw, "a", "linkfile.txt")); } catch { fileLink = false; } // Windows needs a privilege for file links
  const [, list] = await get(e, "/v1/library/raw/a/files");
  assert.deepEqual(list.files.map((f: any) => f.path), ["readme.txt", "sub/deep.log"]);
  assert.deepEqual(await get(e, "/v1/library/raw/a/files/linkdir/x.txt"), [404, { error: "file not found" }]);
  assert.ok(!JSON.stringify((await get(e, "/v1/library/raw/items"))[1]).includes("linkitem"));
  assert.deepEqual(await get(e, "/v1/library/raw/linkitem/files"), [200, { files: [], truncated: false }]);
  assert.deepEqual(await get(e, "/v1/library/raw/linkitem/files/x.txt"), [404, { error: "file not found" }]);
  if (fileLink) assert.deepEqual(await get(e, "/v1/library/raw/a/files/linkfile.txt"), [404, { error: "file not found" }]);
  else t.diagnostic("file symlink not created: the file-link case was not run");
});

test("원본 보기 한도: 8단계 아래 폴더와 2,000개 넘는 파일은 빠지고 truncated", async () => {
  const { e, raw } = await env();
  const deep = Array.from({ length: SOURCE.depth }, (_, i) => `d${i}`);
  file(path.join(raw, "c", ...deep, "ok.txt"), "8 folders down");
  file(path.join(raw, "c", ...deep, "d8", "no.txt"), "9 folders down");
  let [, r] = await get(e, "/v1/library/raw/c/files");
  assert.deepEqual([r.files.map((f: any) => f.path), r.truncated], [[[...deep, "ok.txt"].join("/")], true]);
  assert.equal((await get(e, `/v1/library/raw/c/files/${[...deep, "d8", "no.txt"].join("/")}`))[0], 400); // past the depth no path is valid
  for (let i = 0; i < SOURCE.files + 1; i++) file(path.join(raw, "many", `f${String(i).padStart(4, "0")}.txt`), "");
  [, r] = await get(e, "/v1/library/raw/many/files");
  assert.deepEqual([r.files.length, r.files.at(-1).path, r.truncated], [2000, "f1999.txt", true]);
});

test("원본 글: 바이너리 415, 256 KiB에서 자를 때 글자를 반으로 자르지 않음, CP949와 UTF-16 BOM", async () => {
  const { e, raw } = await env();
  const at = (p: string) => get(e, `/v1/library/raw/d/files/${p}`);
  file(path.join(raw, "d", "bin.dat"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
  assert.deepEqual(await at("bin.dat"), [415, { error: "not a text file" }]);
  const big = "가".repeat(Math.ceil(SOURCE.read / 3) + 10); // 3 bytes each: 256 KiB ends inside a character
  file(path.join(raw, "d", "big.txt"), big);
  let [st, r] = await at("big.txt");
  assert.deepEqual([st, r.bytes, r.truncated, r.content], [200, Buffer.byteLength(big), true, "가".repeat(Math.floor(SOURCE.read / 3))]);
  file(path.join(raw, "d", "big2.txt"), "abc\n" + big); // the cut last line does not vote the file into euc-kr
  [, r] = await at("big2.txt");
  assert.equal(r.content, "abc\n" + "가".repeat(Math.floor((SOURCE.read - 4) / 3)));
  file(path.join(raw, "d", "kr.txt"), Buffer.concat([Buffer.from("log: "), Buffer.from([0xbe, 0xc8, 0xb3, 0xe7, 0x20, 0x8c, 0x63]), Buffer.from("\r\nok\n")]));
  assert.deepEqual(await at("kr.txt"), [200, { path: "kr.txt", bytes: 17, content: "log: 안녕 똠\r\nok\n", truncated: false }]);
  file(path.join(raw, "d", "u16.txt"), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("안녕 a", "utf16le")]));
  assert.equal((await at("u16.txt"))[1].content, "안녕 a");
  file(path.join(raw, "d", "u16nobom.txt"), Buffer.from("ab", "utf16le")); // NUL bytes with no BOM: not text, as the spec reads
  assert.deepEqual(await at("u16nobom.txt"), [415, { error: "not a text file" }]);
  file(path.join(raw, "d", "empty.txt"), "");
  assert.deepEqual((await at("empty.txt"))[1], { path: "empty.txt", bytes: 0, content: "", truncated: false });
});

test("sourceText: UTF-16 BOM 파일을 자르면 짝 잃은 대리 문자를 버림, 뒤쪽 NUL은 글로 둠", () => {
  const u = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("a😀", "utf16le")]);
  assert.equal(sourceText(u.subarray(0, u.length - 1), true), "a");
  assert.equal(sourceText(Buffer.concat([Buffer.from("x".repeat(SOURCE.head)), Buffer.from([0])]), false), "x".repeat(SOURCE.head) + "\0");
});

test("관문 시작: LIBRARY_SOURCE_VIEW=true일 때만 LIBRARY_ROOTS를 읽고, 검사는 에이전트 서버와 같은 문구에 실행 폴더도 막음", () => {
  const root = mkdtempSync(path.join(tmpdir(), "gw-roots-"));
  dirs.push(root);
  const main = path.resolve(import.meta.dirname, "../../src/gateway/main.ts");
  const run = (v: string, extra: Record<string, string> = { LIBRARY_SOURCE_VIEW: "true" }, port = "65532") => spawnSync(process.execPath, [main], { env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP, NFS_ROOT: path.join(root, "nfs"), LOG_ROOT: path.join(root, "logs"), INTERNAL_TOKEN: "t", PORT: port, LIBRARY_ROOTS: v, ...extra }, encoding: "utf8", timeout: 20_000 });
  const priv = (p: string) => `LIBRARY_ROOTS: "${p}" overlaps a folder that must stay private`;
  const agentRun = path.join(root, "agent-run"), wikiRun = path.join(root, "wiki-run"), defaultWikiRun = path.join(tmpdir(), "lot-wiki-run", "x");
  for (const [v, msg, extra] of [["rel/dir", `LIBRARY_ROOTS: "rel/dir" is not an absolute path`], [path.join(root, "nfs", "agent", "x"), priv(path.join(root, "nfs", "agent", "x"))], [path.join(root, "logs"), priv(path.join(root, "logs"))], [path.join(root, "nfs", "agent", "run_script"), priv(path.join(root, "nfs", "agent", "run_script"))],
    [path.join(agentRun, "x"), priv(path.join(agentRun, "x")), { LOCAL_RUN_DIR: agentRun }], [path.join(wikiRun, "x"), priv(path.join(wikiRun, "x")), { WIKI_RUN_DIR: wikiRun }], [defaultWikiRun, priv(defaultWikiRun)]] as [string, string, Record<string, string>?][]) {
    const r = run(v, { LIBRARY_SOURCE_VIEW: "true", ...extra });
    assert.equal(r.status, 1, v);
    assert.ok(r.stderr.split(/\r?\n/).includes(msg), r.stderr);
  }
  // Without the switch (or with any other value) LIBRARY_ROOTS is not read: start goes on to the next check, here a bad PORT.
  for (const extra of [{}, { LIBRARY_SOURCE_VIEW: "1" }, { LIBRARY_SOURCE_VIEW: "TRUE" }, { LIBRARY_SOURCE_VIEW: "" }] as Record<string, string>[]) {
    const r = run("rel/dir", extra, "0");
    assert.equal(r.status, 1, JSON.stringify(extra));
    assert.ok(r.stderr.includes("invalid PORT: 0") && !r.stderr.includes("LIBRARY_ROOTS"), r.stderr);
  }
});

test("원본 보기: 실행 폴더 표시 파일이 있는 폴더는 뿌리·항목·하위 폴더 어디서든 읽지 않음", async () => {
  const { e, raw, srcRoot } = await env();
  // a category whose source root holds a marker, and one whose root lies inside a marked folder
  file(path.join(srcRoot, "runcat", RUN_DIR_MARKERS.agent), "");
  file(path.join(srcRoot, "runcat", "a", "auth.json"), "{\"key\":1}");
  file(path.join(srcRoot, "runbox", RUN_DIR_MARKERS.wiki), "");
  file(path.join(srcRoot, "runbox", "inner", "a", "models.json"), "{}");
  writeFileSync(e.p.libraryFile, JSON.stringify([{ name: "raw", source: raw, description: "d" }, { name: "runcat", source: path.join(srcRoot, "runcat"), description: "d" }, { name: "inrun", source: path.join(srcRoot, "runbox", "inner"), description: "d" }]));
  for (const c of ["runcat", "inrun"]) {
    assert.deepEqual(await get(e, `/v1/library/${c}/items`), [200, { items: [] }], c);
    assert.deepEqual(await get(e, `/v1/library/${c}/a/files`), [200, { files: [], truncated: false }], c);
    assert.deepEqual(await get(e, `/v1/library/${c}/a/files/${c === "runcat" ? "auth.json" : "models.json"}`), [404, { error: "file not found" }], c);
  }
  // an item that is a run folder, and a run folder below an item
  file(path.join(raw, "m", RUN_DIR_MARKERS.agent), "");
  file(path.join(raw, "m", "auth.json"), "{}");
  file(path.join(raw, "a", "keys", RUN_DIR_MARKERS.wiki), "");
  file(path.join(raw, "a", "keys", "auth.json"), "{}");
  assert.deepEqual((await get(e, "/v1/library/raw/items"))[1].items.map((i: any) => i.name), ["a", "b"]);
  assert.deepEqual(await get(e, "/v1/library/raw/m/files"), [200, { files: [], truncated: false }]);
  assert.deepEqual(await get(e, "/v1/library/raw/m/files/auth.json"), [404, { error: "file not found" }]);
  assert.deepEqual((await get(e, "/v1/library/raw/a/files"))[1].files.map((f: any) => f.path), ["readme.txt", "sub/deep.log"]);
  assert.deepEqual(await get(e, "/v1/library/raw/a/files/keys/auth.json"), [404, { error: "file not found" }]);
});

test("원본 보기는 HTTP에만: 보기가 켜져도 MCP list_library_items는 출력 폴더의 항목", async () => {
  const { e } = await env();
  mkdirSync(path.join(e.p.libraryRoot, "raw", "outitem"), { recursive: true });
  assert.deepEqual((await get(e, "/v1/library/raw/items"))[1].items.map((i: any) => i.name), ["a", "b"]);
  const c = new Client({ name: "test", version: "0.0.0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${e.port}/mcp`), { requestInit: { headers: { authorization: "Bearer " + e.k.alice } } }));
  try {
    const r: any = await c.callTool({ name: "list_library_items", arguments: { category: "raw" } });
    assert.deepEqual(r.structuredContent.items.map((i: any) => i.name), ["outitem"]);
  } finally { await c.close(); }
});

test("원본 보기: 하드 링크가 더 있는 파일은 목록에 없고 읽으면 404", async (t) => {
  const { e, raw, srcRoot } = await env();
  try { linkSync(path.join(srcRoot, "hide", "a", "x.txt"), path.join(raw, "a", "hard.txt")); } catch { return t.skip("하드 링크를 만들 수 없는 환경"); }
  assert.deepEqual((await get(e, "/v1/library/raw/a/files"))[1].files.map((f: any) => f.path), ["readme.txt", "sub/deep.log"]);
  assert.deepEqual(await get(e, "/v1/library/raw/a/files/hard.txt"), [404, { error: "file not found" }]);
});

test("readSource: 검사 뒤 바뀐 FIFO도 기다리지 않고 404", { timeout: 10_000 }, async (t) => {
  if (process.platform === "win32") return t.skip("Windows에는 FIFO와 O_NONBLOCK이 없음");
  const d = mkdtempSync(path.join(tmpdir(), "gw-fifo-"));
  dirs.push(d);
  if (spawnSync("mkfifo", [path.join(d, "p")]).status !== 0) return t.skip("mkfifo를 쓸 수 없는 환경");
  await assert.rejects(readSource(path.join(d, "p")), (err: any) => err.statusCode === 404 && err.message === "file not found");
});

test("원본 보기: 두 번째 등록부 읽기에서 권한이 줄거나 위키가 켜졌으면 없는 카테고리와 같은 404", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "gw-src2-"));
  dirs.push(root);
  file(path.join(root, "src", "a", "x.txt"), "x");
  const first: Category = { name: "raw", description: "d", wiki: false, profiles: [], builtin: false, sourceRoot: path.join(root, "src"), outRoot: path.join(root, "out") };
  let second: Category = first;
  const w = createWiki(paths(path.join(root, "nfs"), path.join(root, "logs")), { registry: async () => [first] }, { source: { categories: async () => [second] } });
  const ctx = { caller: { subject: "u", profiles: ["p1"], admin: false }, audit: () => {} };
  assert.equal(((await w.readFile(ctx, { category: "raw", item: "a", path: "x.txt" })).body as any).content, "x");
  for (const changed of [{ profiles: ["p2"] }, { wiki: true }]) {
    second = { ...first, ...changed };
    for (const call of [() => w.listFiles(ctx, { category: "raw", item: "a" }), () => w.readFile(ctx, { category: "raw", item: "a", path: "x.txt" }), () => w.listItemsWithSource(ctx, { category: "raw" })]) {
      await assert.rejects(call(), (err: any) => err.statusCode === 404 && err.message === "category not found", JSON.stringify(changed));
    }
  }
});
