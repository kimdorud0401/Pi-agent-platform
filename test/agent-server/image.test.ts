import assert from "node:assert/strict";
import fs, { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { buildAgentServer } from "../../src/agent-server/http.ts";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { SessionManager } from "../../src/agent-server/session-manager.ts";
import { IMAGE_MAX, readSessionImage } from "../../src/agent-server/session-image.ts";
import { paths } from "../../src/shared/paths.ts";

const FAKE_PI = path.resolve(import.meta.dirname, "../fixtures/fake-pi.mjs");
const TOKEN = "t";
const managers: SessionManager[] = [];
const dirs: string[] = [];
after(async () => {
  await Promise.all(managers.map((m) => m.stop().catch(() => {})));
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const PNG = Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.from("rest")]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
const GIF = Buffer.from("GIF89a-rest");
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 ")]);
const SVG = Buffer.from('<?xml version="1.0"?>\n<!-- c --><svg xmlns="http://www.w3.org/2000/svg"></svg>');
const HEADERS = { "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox", "cache-control": "private, no-cache" };

// NFS_ROOT is always a temp folder here: the default (C:/nfs on Windows) is never read.
async function setup() {
  const root = mkdtempSync(path.join(tmpdir(), "img-test-"));
  dirs.push(root);
  const nfsRoot = path.join(root, "nfs"), logRoot = path.join(root, "logs"), localRunDir = path.join(root, "local");
  const ext = path.join(root, "ext");
  const [A, B, OUT] = ["a", "b", "outside"].map((n) => { mkdirSync(path.join(ext, n), { recursive: true }); return realpathSync.native(path.join(ext, n)); });
  const p = paths(nfsRoot, logRoot);
  mkdirSync(path.join(p.profileDir("p1"), "agent"), { recursive: true });
  writeFileSync(path.join(p.profileDir("p1"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake", extraPaths: [{ path: A }], allowSessionPaths: true }));
  const m = new SessionManager({ nfsRoot, logRoot, serverId: "s1", addr: "s1:1", maxActive: 5, extraPathRoots: [ext], localRunDir, adapters: { pi: piAdapter }, cliPathFor: () => FAKE_PI, leaseTtlMs: 3000, renewMs: 300 });
  managers.push(m);
  await m.start();
  const app = buildAgentServer(m, TOKEN);
  const s = await m.create({ profile: "p1", owner: "u1", extraPaths: [{ path: B }] });
  const ws = p.sessionDir("p1", s.id); // no lot, no workspace: Pi's cwd is the session folder
  const get = (q: string) => app.inject({ method: "GET", url: `/internal/sessions/p1/${s.id}/image${q}`, headers: { "x-internal-token": TOKEN } });
  const img = (p: string) => get(`?path=${encodeURIComponent(p)}`);
  return { m, app, p, s, ws, A, B, OUT, img, get, localRunDir, root };
}
const w = (f: string, b: Buffer | string) => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, b); return f; };
const notFound = (r: { statusCode: number; json(): any }, why: string) => { assert.equal(r.statusCode, 404, why); assert.deepEqual(r.json(), { error: "image not found" }, why); };

test("image: 형식마다 확장자와 내용이 맞으면 바이트 그대로와 안전 헤더, 상대·절대 경로", async () => {
  const e = await setup();
  const cases: [string, Buffer, string][] = [["a.png", PNG, "image/png"], ["b.jpg", JPG, "image/jpeg"], ["c.JPEG", JPG, "image/jpeg"], ["d.gif", GIF, "image/gif"], ["e.webp", WEBP, "image/webp"], ["out/f.svg", SVG, "image/svg+xml"]];
  for (const [name, bytes, type] of cases) {
    const f = w(path.join(e.ws, name), bytes);
    for (const q of [name, f]) {
      const r = await e.img(q);
      assert.equal(r.statusCode, 200, q);
      assert.equal(r.headers["content-type"], type);
      for (const [k, v] of Object.entries(HEADERS)) assert.equal(r.headers[k], v, k);
      assert.ok(r.rawPayload.equals(bytes), q);
    }
  }
});

test("image: 프로파일의 추가 경로와 세션이 고른 추가 경로 안의 파일", async () => {
  const e = await setup();
  assert.equal((await e.img(w(path.join(e.A, "x.png"), PNG))).statusCode, 200);
  assert.equal((await e.img(w(path.join(e.B, "sub", "y.png"), PNG))).statusCode, 200);
});

test("image: 읽기만 한다: Pi를 띄우지 않고 폴더도 만들지 않는다", async () => {
  const e = await setup();
  w(path.join(e.ws, "a.png"), PNG);
  await e.img("a.png");
  await e.img("nope/none.png");
  assert.equal(e.m.activeCount, 0);
  assert.equal(existsSync(path.join(e.localRunDir, "p1", e.s.id)), false); // a start makes its run copy here
  assert.equal(existsSync(path.join(e.ws, "nope")), false);
  // a lot session whose output folder does not exist yet: the read does not make it
  const lot = await e.m.create({ profile: "p1", owner: "u1", lot: "lotx" });
  const out = e.p.lotOut("lotx");
  const q = `/internal/sessions/p1/${lot.id}/image?path=a.png`, h = { "x-internal-token": TOKEN };
  notFound(await e.app.inject({ method: "GET", url: q, headers: h }), "lot folder missing");
  assert.equal(existsSync(out), false);
  w(path.join(out, "a.png"), PNG); // relative paths resolve against the lot's output folder, as Pi's cwd
  assert.equal((await e.app.inject({ method: "GET", url: q, headers: h })).statusCode, 200);
});

test("image: path가 없거나 비면 400, 8 MB가 넘으면 413(정확히 8 MB는 통과)", async () => {
  const e = await setup();
  for (const q of ["", "?path="]) {
    const r = await e.get(q);
    assert.equal(r.statusCode, 400);
    assert.deepEqual(r.json(), { error: "path is required" });
  }
  assert.equal((await e.get("?path=a&path=b")).statusCode, 400);
  w(path.join(e.ws, "big.png"), Buffer.concat([PNG, Buffer.alloc(IMAGE_MAX + 1 - PNG.length)]));
  const big = await e.img("big.png");
  assert.equal(big.statusCode, 413);
  assert.deepEqual(big.json(), { error: "image is larger than 8 MB" });
  w(path.join(e.ws, "max.png"), Buffer.concat([PNG, Buffer.alloc(IMAGE_MAX - PNG.length)]));
  assert.equal((await e.img("max.png")).statusCode, 200);
});

test("image: 그 밖의 모든 실패는 같은 404 image not found", async () => {
  const e = await setup();
  w(path.join(e.ws, "ok.png"), PNG);
  w(path.join(e.ws, "fake.png"), Buffer.from("not a png"));
  w(path.join(e.ws, "fake.svg"), "<html></html>");
  w(path.join(e.ws, "note.txt"), "x");
  w(path.join(e.ws, "swap.png"), JPG); // a JPEG under a .png name
  mkdirSync(path.join(e.ws, "dir.png"));
  const outFile = w(path.join(e.OUT, "o.png"), PNG);
  // a sibling folder that shares the workspace's name as a prefix
  const sib = w(path.join(path.dirname(e.ws), `${path.basename(e.ws)}-other`, "s.png"), PNG);
  const cases: [string, string][] = [
    ["missing", "none.png"], ["dotdot", "../../../../outside/o.png"], ["outside absolute", outFile], ["sibling prefix", sib],
    ["wrong content", "fake.png"], ["svg without svg", "fake.svg"], ["jpeg as png", "swap.png"], ["txt", "note.txt"], ["directory", "dir.png"],
    ["nul", "ok.png\0.txt"], ["unc", "\\\\host\\share\\a.png"], ["unc slashes", "//host/share/a.png"], ["device", "\\\\.\\C:\\a.png"], ["extended", "\\\\?\\C:\\a.png"],
    ["too long", "a".repeat(4097) + ".png"], ["no extension", "ok"],
  ];
  if (process.platform === "win32") cases.push(["stream", "ok.png:stream"], ["drive stream", `${e.ws}\\ok.png:stream`]);
  for (const [why, q] of cases) notFound(await e.img(q), why);
  assert.equal((await e.img("ok.png")).statusCode, 200);
});

test("image: 작업 폴더 안의 링크가 밖을 가리키면 404", async (t) => {
  const e = await setup();
  const target = w(path.join(e.OUT, "secret.png"), PNG);
  const made: string[] = [];
  const link = (to: string, name: string, type: "junction" | "file") => { try { symlinkSync(to, path.join(e.ws, name), type); made.push(name); } catch {} }; // a file link needs a privilege on Windows
  link(e.OUT, "link", "junction");
  link(target, "file-link.png", "file");
  if (!made.length) return t.skip("the OS refused to create a junction or symlink");
  if (made.includes("link")) notFound(await e.img("link/secret.png"), "folder link");
  if (made.includes("file-link.png")) notFound(await e.img("file-link.png"), "file link");
});

test("image: 로그·실행 폴더·lot 산출물 같은 그 밖의 자리는 404", async () => {
  const e = await setup();
  for (const [name, dir] of [["log", e.p.logRoot], ["lots", e.p.lotsRoot], ["profile", e.p.profileDir("p1")]] as const) notFound(await e.img(w(path.join(dir, "x.png"), PNG)), name);
});

const scratch = () => { const d = realpathSync.native(mkdtempSync(path.join(tmpdir(), "img-unit-"))); dirs.push(d); return d; };
const status = (p: Promise<unknown>) => p.then(() => 200, (e: { statusCode?: number }) => e.statusCode);

test("image: 앞의 두 글자가 / 또는 \\이면 파일 시스템을 부르기 전에 404 (SMB로 나가지 않는다)", async (t) => {
  // Recording stand-ins that never call through: nothing here may reach a real UNC path.
  const real = t.mock.method(fs.realpathSync, "native", () => { throw new Error("no filesystem call expected"); });
  const open = t.mock.method(fs.promises, "open", async () => { throw new Error("no filesystem call expected"); });
  const stat = t.mock.method(fs.promises, "stat", async () => { throw new Error("no filesystem call expected"); });
  const cwd = path.join(tmpdir(), "never-read");
  for (const p of ["\\\\host\\share\\a.png", "//host/share/a.png", "/\\host\\share\\a.png", "\\/host/share/a.png", "\\\\?\\UNC\\host\\share\\a.png", "\\\\.\\pipe\\x.png", "\\\\?\\C:\\a.png"]) {
    assert.equal(await status(readSessionImage(cwd, [], p)), 404, p);
  }
  assert.equal(real.mock.callCount() + open.mock.callCount() + stat.mock.callCount(), 0);
});

test("image: 확인한 뒤 경로가 밖을 가리키게 바뀌면 404 (연 파일과 확인한 파일이 같아야 한다)", async (t) => {
  const root = scratch(), ws = path.join(root, "ws"), out = path.join(root, "out");
  w(path.join(ws, "dir", "a.png"), PNG);
  w(path.join(out, "a.png"), Buffer.concat([PNG, Buffer.from("secret")]));
  const abs = path.join(ws, "dir", "a.png"), orig = fs.realpathSync.native;
  let swapped: boolean | undefined;
  // Right after the path is checked, its folder becomes a link to a folder outside.
  t.mock.method(fs.realpathSync, "native", (p: string) => {
    const r = orig(p);
    if (p === abs && swapped === undefined) {
      fs.renameSync(path.join(ws, "dir"), path.join(ws, "dir-old"));
      try { symlinkSync(out, path.join(ws, "dir"), "junction"); swapped = true; } catch { swapped = false; }
    }
    return r;
  });
  const r = await status(readSessionImage(ws, [], "dir/a.png"));
  if (!swapped) return t.skip("the OS refused to create a junction or symlink");
  assert.equal(r, 404);
});

test("image: 파일은 한 번 열고, 성공·404·413 모두 닫는다", async (t) => {
  const ws = scratch();
  w(path.join(ws, "ok.png"), PNG);
  w(path.join(ws, "fake.png"), "not a png");
  w(path.join(ws, "big.png"), Buffer.concat([PNG, Buffer.alloc(IMAGE_MAX)]));
  const orig = fs.promises.open, handles: fs.promises.FileHandle[] = [];
  t.mock.method(fs.promises, "open", async (...a: Parameters<typeof orig>) => { const h = await orig(...a); handles.push(h); return h; });
  assert.equal(await status(readSessionImage(ws, [], "ok.png")), 200);
  assert.equal(await status(readSessionImage(ws, [], "fake.png")), 404);
  assert.equal(await status(readSessionImage(ws, [], "big.png")), 413);
  assert.equal(handles.length, 3);
  for (const h of handles) assert.equal(h.fd, -1, "closed");
});

test("image: SVG 앞의 주석이 많아도 바로 끝난다", async () => {
  const ws = scratch();
  w(path.join(ws, "many.svg"), "<!---->".repeat(10_000) + "<svg></svg>");
  w(path.join(ws, "evil.svg"), "<!---->".repeat(10_000) + "x");
  const t0 = performance.now();
  assert.equal(await status(readSessionImage(ws, [], "many.svg")), 200);
  assert.equal(await status(readSessionImage(ws, [], "evil.svg")), 404);
  assert.ok(performance.now() - t0 < 1000, `${performance.now() - t0} ms`);
});

test("image: Windows에서 대소문자만 다른 경로도 된다", { skip: process.platform !== "win32" }, async () => {
  const e = await setup();
  const f = w(path.join(e.ws, "Case.PNG"), PNG);
  assert.equal((await e.img(f.toUpperCase())).statusCode, 200);
  assert.equal((await e.img(f.toLowerCase())).statusCode, 200);
  assert.equal((await e.img("case.png")).statusCode, 200);
});

test("image: 작업 폴더 세션은 그 폴더가 상대 경로의 기준", async () => {
  const e = await setup();
  const wsDir = path.join(path.dirname(e.A), "ws");
  mkdirSync(wsDir);
  const real = realpathSync.native(wsDir);
  writeFileSync(path.join(e.p.profileDir("p1"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake", sessionWorkspace: true }));
  const s = await e.m.create({ profile: "p1", owner: "u1", workspace: real });
  w(path.join(real, "chart.png"), PNG);
  w(path.join(e.p.sessionDir("p1", s.id), "own.png"), PNG); // the session folder is not its cwd now
  const get = (q: string) => e.app.inject({ method: "GET", url: `/internal/sessions/p1/${s.id}/image?path=${q}`, headers: { "x-internal-token": TOKEN } });
  assert.equal((await get("chart.png")).statusCode, 200);
  notFound(await get("own.png"), "session folder");
});

test("image: 버퍼는 파일 크기만큼만 잡고, 확인한 뒤 커진 파일은 404", async (t) => {
  const ws = scratch();
  w(path.join(ws, "ok.png"), PNG);
  const sizes: number[] = [], alloc = Buffer.allocUnsafe;
  t.mock.method(Buffer, "allocUnsafe", (n: number) => { sizes.push(n); return alloc(n); });
  assert.equal(await status(readSessionImage(ws, [], "ok.png")), 200);
  assert.ok(sizes.includes(PNG.length + 1), String(sizes));
  assert.ok(sizes.every((n) => n < IMAGE_MAX), String(sizes));
  t.mock.restoreAll();
  // The fstat says 4 bytes but the file holds more: it grew after the check.
  const orig = fs.promises.open;
  t.mock.method(fs.promises, "open", async (...a: Parameters<typeof orig>) => {
    const h = await orig(...a), stat = h.stat.bind(h);
    h.stat = (async (o: fs.StatOptions) => Object.assign(await stat(o as never), { size: 4n })) as unknown as typeof h.stat;
    return h;
  });
  assert.equal(await status(readSessionImage(ws, [], "ok.png")), 404);
});

test("image: 앞 주석이 8 MB 가까운 SVG도 500이 아니라 404 (앞 256 KB만 본다)", async () => {
  const e = await setup();
  w(path.join(e.ws, "huge.svg"), "<!--" + "x".repeat(IMAGE_MAX - 100) + "--><svg></svg>");
  notFound(await e.img("huge.svg"), "huge comment");
  w(path.join(e.ws, "late.svg"), "<!--" + "x".repeat(256 * 1024) + "--><svg></svg>");
  notFound(await e.img("late.svg"), "svg starts after 256 KB");
});

test("image: Windows 장치 이름이 든 경로는 어느 플랫폼에서나 파일 시스템을 부르기 전에 404", async (t) => {
  const real = t.mock.method(fs.realpathSync, "native", () => { throw new Error("no filesystem call expected"); });
  const open = t.mock.method(fs.promises, "open", async () => { throw new Error("no filesystem call expected"); });
  const stat = t.mock.method(fs.promises, "stat", async () => { throw new Error("no filesystem call expected"); });
  const cwd = path.join(tmpdir(), "never-read");
  for (const p of ["con.png", "CON.png", "nul.svg", "out/AUX.png", "out\\prn\\a.png", "Com1.tar.png", "lpt9..png", "con .png", "con. .png", "LPT³.png", "dir/nul/x.gif", "C:con.png", "c:nul.svg", "com0.png", "LPT0.gif"]) {
    assert.equal(await status(readSessionImage(cwd, [], p)), 404, p);
  }
  assert.equal(real.mock.callCount() + open.mock.callCount() + stat.mock.callCount(), 0);
  t.mock.restoreAll();
  const ws = scratch();
  for (const name of ["console.png", "con1.png", "nulls.png", "acon.png", "com10.png"]) {
    w(path.join(ws, name), PNG);
    assert.equal(await status(readSessionImage(ws, [], name)), 200, name);
  }
});
