import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, afterEach, test } from "node:test";
import type { AgentAdapter, StartSpec } from "../../src/agent-server/adapter.ts";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { SessionManager } from "../../src/agent-server/session-manager.ts";
import { buildGateway } from "../../src/gateway/http.ts";
import { KeyStore } from "../../src/gateway/keys.ts";
import { UserStore } from "../../src/gateway/users.ts";
import { openLot } from "../../src/log-structurer/lot.ts";
import { extraForbidden, parseExtraRoots } from "../../src/shared/extra-paths.ts";
import { createLibrary } from "../../src/shared/library.ts";
import { paths } from "../../src/shared/paths.ts";
import { checkWikiRoots } from "../../src/shared/wiki-roots.ts";
import { FAKE_PI, fakeWiki, writeProfile } from "../log-structurer/wiki-env.ts";

const dirs: string[] = [];
const closers: (() => Promise<unknown>)[] = [];
after(async () => {
  for (const c of closers) await c().catch(() => {});
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
// The two settings are read from the environment by paths(): every test starts and ends without them.
const clear = () => { delete process.env.LOT_WIKI_ROOT; delete process.env.LIBRARY_WIKI_ROOT; };
afterEach(clear);

function mk() {
  clear();
  const root = mkdtempSync(path.join(tmpdir(), "wiki-roots-"));
  dirs.push(root);
  const nfsRoot = path.join(root, "nfs"), logRoot = path.join(root, "logs"), lots = path.join(root, "out", "lots"), lib = path.join(root, "out", "lib");
  mkdirSync(path.join(nfsRoot, "agent"), { recursive: true });
  mkdirSync(logRoot, { recursive: true });
  const on = () => { process.env.LOT_WIKI_ROOT = lots; process.env.LIBRARY_WIKI_ROOT = lib; };
  return { root, nfsRoot, logRoot, lots, lib, on };
}

test("설정이 없으면 경로는 예전과 같다", () => {
  const e = mk();
  const p = paths(e.nfsRoot, e.logRoot);
  assert.equal(p.lotsRoot, path.join(e.nfsRoot, "agent", "lots"));
  assert.equal(p.libraryRoot, path.join(e.nfsRoot, "agent", "library"));
  assert.equal(p.lotOut("L1"), path.join(e.nfsRoot, "agent", "lots", "L1"));
  assert.deepEqual(checkWikiRoots(e.nfsRoot, e.logRoot), []);
  process.env.LOT_WIKI_ROOT = "  "; // blank counts as unset
  assert.equal(paths(e.nfsRoot, e.logRoot).lotsRoot, p.lotsRoot);
});

test("설정하면 lot과 라이브러리의 출력 폴더만 옮겨진다", async () => {
  const e = mk();
  const before = paths(e.nfsRoot, e.logRoot);
  e.on();
  const p = paths(e.nfsRoot, e.logRoot);
  assert.equal(p.lotsRoot, e.lots);
  assert.equal(p.lotOut("L1"), path.join(e.lots, "L1"));
  assert.equal(p.libraryRoot, e.lib);
  for (const k of ["profilesRoot", "sessionsBase", "authDir", "libraryFile", "logRoot", "codeRoot"] as const) assert.equal(p[k], before[k]);
  assert.deepEqual(checkWikiRoots(e.nfsRoot, e.logRoot), []);
  // Categories carry the same roots to the structurer and to sessions.
  mkdirSync(path.dirname(p.libraryFile), { recursive: true });
  writeFileSync(p.libraryFile, JSON.stringify([{ name: "manuals", source: path.join(e.root, "src"), description: "d" }]));
  const cats = await createLibrary({ nfsRoot: e.nfsRoot, logRoot: e.logRoot, roots: [], forbidden: [], log: () => {} }).registry();
  assert.deepEqual(cats.map((c) => c.outRoot), [e.lots, path.join(e.lib, "manuals")]);
});

test("시작 검사: 상대 경로, 비공개 폴더·LOG_ROOT·서로와 겹침은 거절", () => {
  const e = mk();
  const bad = (lot: string | undefined, lib: string | undefined, re: RegExp, priv: string[] = []) => {
    clear();
    if (lot !== undefined) process.env.LOT_WIKI_ROOT = lot;
    if (lib !== undefined) process.env.LIBRARY_WIKI_ROOT = lib;
    assert.throws(() => checkWikiRoots(e.nfsRoot, e.logRoot, priv), re);
  };
  bad("out/lots", undefined, /LOT_WIKI_ROOT must be an absolute path/);
  bad(path.join(e.nfsRoot, "agent", "auth"), undefined, /LOT_WIKI_ROOT must not be, contain or lie inside NFS_ROOT\/agent/);
  bad(e.nfsRoot, undefined, /NFS_ROOT\/agent/); // the whole NFS root holds agent/
  bad(undefined, path.join(e.logRoot, "wiki"), /LIBRARY_WIKI_ROOT must not be, contain or lie inside LOG_ROOT/);
  bad(e.lots, undefined, /a run folder/, [path.join(e.lots, "run")]);
  bad(e.lots, path.join(e.lots, "library"), /one another/);
  bad(path.resolve(import.meta.dirname, "../.."), undefined, /LOT_WIKI_ROOT must not be or contain the program folder/);
  // Naming the default place is the same as leaving it unset.
  clear();
  process.env.LOT_WIKI_ROOT = path.join(e.nfsRoot, "agent", "lots");
  assert.deepEqual(checkWikiRoots(e.nfsRoot, e.logRoot), []);
});

test("예전 위치에 폴더가 남아 있으면 경고하고, 옮기지는 않는다", () => {
  const e = mk();
  const old = path.join(e.nfsRoot, "agent", "lots", "L1");
  mkdirSync(old, { recursive: true });
  e.on();
  const w = checkWikiRoots(e.nfsRoot, e.logRoot);
  assert.equal(w.length, 1);
  assert.match(w[0]!, /^LOT_WIKI_ROOT is set but the default folder still holds 1 entries/);
  assert.ok(existsSync(old) && !existsSync(path.join(e.lots, "L1")));
});

test("옮긴 위키 폴더는 추가 경로·워크스페이스·라이브러리 원본의 상한이 될 수 없다", () => {
  const e = mk();
  e.on();
  const forbidden = extraForbidden(e.nfsRoot, e.logRoot, path.join(e.root, "local"));
  assert.ok(forbidden.includes(e.lots) && forbidden.includes(e.lib));
  assert.throws(() => parseExtraRoots(path.join(e.root, "out"), forbidden), /overlaps a folder that must stay private/);
  assert.throws(() => parseExtraRoots(path.join(e.lots, "L1"), forbidden, "LIBRARY_ROOTS"), /LIBRARY_ROOTS/);
});

test("구조화 서비스는 옮긴 폴더에 쓰고, 관문과 세션은 거기서 읽는다", async () => {
  const e = mk();
  e.on();
  const p = paths(e.nfsRoot, e.logRoot);

  // 1. structurer: state.json and the wiki land under LOT_WIKI_ROOT, nothing under <nfs>/agent/lots
  await writeProfile(e.nfsRoot);
  mkdirSync(path.join(e.logRoot, "L1"), { recursive: true });
  writeFileSync(path.join(e.logRoot, "L1", "a.log"), "line 1\nline 2\n");
  const wiki = fakeWiki(e.nfsRoot, e.logRoot, path.join(e.root, "run"));
  const cfg = { nfsRoot: e.nfsRoot, logRoot: e.logRoot, rangeBytes: 200, encodings: ["utf-8"], passBudgetMs: 60_000, tailSettleMs: 0, idleStopMs: 86_400_000, now: Date.now, log: () => {} };
  const r = await (await openLot(cfg, { wiki, systemOf: () => null, mayWrite: () => true }, "L1")).pass();
  assert.equal(r.failed, false);
  const out = path.join(e.lots, "L1");
  assert.ok(Object.hasOwn(JSON.parse(readFileSync(path.join(out, "state.json"), "utf8")).files, "a.log"));
  assert.match(readFileSync(path.join(out, "wiki", "overview.md"), "utf8"), /a\.log 1-2줄/);
  assert.ok(!existsSync(p.lotsDefault));

  // 2. gateway: the wiki API lists and reads those pages
  const keys = new KeyStore(path.join(p.authDir, "keys.json"));
  const gw = buildGateway({ nfsRoot: e.nfsRoot, logRoot: e.logRoot, internalToken: "t", keys, users: new UserStore(path.join(p.authDir, "users.json"), ["root"]) });
  await gw.listen({ port: 0, host: "127.0.0.1" });
  closers.push(() => gw.close());
  const key = (await keys.issue({ subject: "bob", profiles: ["p1"] })).key;
  const get = (url: string) => new Promise<{ status: number; json: any }>((res, rej) => {
    http.get({ host: "127.0.0.1", port: (gw.server.address() as net.AddressInfo).port, path: url, headers: { authorization: `Bearer ${key}` } }, (m) => {
      let text = "";
      m.setEncoding("utf8").on("data", (c) => (text += c)).on("end", () => res({ status: m.statusCode!, json: JSON.parse(text) }));
    }).on("error", rej);
  });
  const list = await get("/v1/lots/L1/wiki");
  assert.equal(list.status, 200);
  assert.ok(list.json.pages.some((x: any) => x.path === "overview.md"));
  assert.match((await get("/v1/lots/L1/wiki/overview.md")).json.content, /a\.log 1-2줄/);

  // 3. agent server: a lot session works in the moved folder, may read the moved root, and gets its overview attached
  mkdirSync(path.join(p.profileDir("p1"), "agent", "skills"), { recursive: true });
  writeFileSync(path.join(p.profileDir("p1"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake" }));
  const specs: StartSpec[] = [];
  const adapter: AgentAdapter = { start: async (s) => { specs.push(s); return piAdapter.start(s); } };
  const m = new SessionManager({ scriptRoot: "/no-scripts", nfsRoot: e.nfsRoot, logRoot: e.logRoot, serverId: "s1", addr: "s1:1", maxActive: 5, extraPathRoots: [], localRunDir: path.join(e.root, "local"), adapters: { pi: adapter }, cliPathFor: () => FAKE_PI, leaseTtlMs: 3000, renewMs: 300 });
  closers.push(() => m.stop());
  await m.start();
  const s = await m.create({ profile: "p1", owner: "u1", lot: "L1" });
  const answer = (await m.send("p1", s.id, "q")).text;
  assert.match(answer, /^echo: \[lot 현황 요약\]\n[\s\S]*a\.log 1-2줄[\s\S]*\[요청\]\nq$/);
  assert.equal(specs[0]!.cwd, out);
  assert.ok(specs[0]!.allowedRoots.includes(e.lots) && specs[0]!.allowedRoots.includes(e.logRoot));
  assert.ok(!specs[0]!.allowedRoots.includes(p.lotsDefault));
});
