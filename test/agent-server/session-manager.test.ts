import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { AgentAdapter, StartSpec } from "../../src/agent-server/adapter.ts";
import { CodeError } from "../../src/agent-server/code-repos.ts";
import { CODE_TOOL_PATH, SCRIPT_TOOL_PATH, piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { assertLogRootSeparate, BusyError, cleanName, NotFoundError, NotOwnerError, SessionManager } from "../../src/agent-server/session-manager.ts";
import type { ManagerConfig } from "../../src/agent-server/session-manager.ts";
import { readLease, renewLease } from "../../src/shared/lease.ts";
import { createLibrary } from "../../src/shared/library.ts";
import type { Category } from "../../src/shared/library.ts";
import { paths } from "../../src/shared/paths.ts";
import { extraForbidden, parseExtraRoots } from "../../src/shared/extra-paths.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FAKE_PI = path.resolve(import.meta.dirname, "../fixtures/fake-pi.mjs");
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(cond: () => boolean, ms = 5000) {
  const t = Date.now();
  while (!cond()) {
    if (Date.now() - t > ms) throw new Error("timeout waiting for condition");
    await sleep(25);
  }
}
const sha = (f: string) => createHash("sha256").update(readFileSync(f)).digest("hex");
const tree = (d: string): string[] => readdirSync(d, { recursive: true, withFileTypes: true }).map((e) => path.join(e.parentPath, e.name)).sort();

const managers: SessionManager[] = [];
const dirs: string[] = [];
after(async () => {
  await Promise.all(managers.map((m) => m.stop().catch(() => {})));
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function setup(opts: { idleTimeoutSec?: number } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "sm-test-"));
  dirs.push(root);
  const nfsRoot = path.join(root, "nfs"), logRoot = path.join(root, "logs"), localRunDir = path.join(root, "local");
  const p = paths(nfsRoot, logRoot);
  const prof = p.profileDir("p1");
  mkdirSync(path.join(prof, "agent", "skills"), { recursive: true });
  writeFileSync(path.join(prof, "agent", "marker.txt"), "marker");
  writeFileSync(path.join(prof, "profile.json"), JSON.stringify({
    agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake", idleTimeoutSec: opts.idleTimeoutSec ?? 600,
  }));
  const pids: number[] = [];
  const specs: StartSpec[] = [];
  const ctl = { stopDelayMs: 0, stopping: false, events: [] as string[], graces: [] as (number | undefined)[] }; // test hook: slow down process stop
  const adapter: AgentAdapter = {
    start: async (s) => { specs.push(s); const h = await piAdapter.start(s); pids.push((h as any).pid);
      const stop = h.stop.bind(h);
      const send = h.send.bind(h);
      h.send = async (m, cb) => { ctl.events.push("send-started"); try { return await send(m, cb); } finally { ctl.events.push("send-finished"); } };
      h.stop = async (g?: number) => { ctl.stopping = true; ctl.graces.push(g); await sleep(ctl.stopDelayMs); return stop(g); };
      return h; },
  };
  const mk = (serverId: string, over: Partial<ManagerConfig> = {}) => {
    const m = new SessionManager({
      nfsRoot, logRoot, serverId, addr: `${serverId}:1`, maxActive: 50, extraPathRoots: [], localRunDir,
      adapters: { pi: adapter }, cliPathFor: () => FAKE_PI, leaseTtlMs: 3000, renewMs: 300, ...over,
    });
    managers.push(m);
    return m;
  };
  return { p, mk, pids, specs, ctl, nfsRoot, localRunDir, prof };
}
const plain = (owner = "u1") => ({ profile: "p1", owner });
const leaseFile = (p: ReturnType<typeof paths>, id: string) => path.join(p.sessionDir("p1", id), "lease.json");

test("lot 세션은 위키의 overview.md를 붙이고, 없으면 예전 summary.md", async () => {
  const { mk, p } = setup();
  const m = mk("s1");
  await m.start();
  const s = await m.create({ profile: "p1", owner: "u1", lot: "L3" });
  mkdirSync(path.join(p.lotOut("L3"), "wiki"), { recursive: true });
  writeFileSync(path.join(p.lotOut("L3"), "summary.md"), "OLD-SUMMARY");
  assert.match((await m.send("p1", s.id, "a")).text, /^echo: \[lot 현황 요약\]\nOLD-SUMMARY\n\n\[요청\]\na$/);
  writeFileSync(path.join(p.lotOut("L3"), "wiki", "overview.md"), "# 개요\nWIKI");
  assert.match((await m.send("p1", s.id, "b")).text, /^echo: \[lot 현황 요약\]\n# 개요\nWIKI\n\n\[요청\]\nb$/);
  // 심볼릭 링크인 overview.md는 붙이지 않는다(위키 API와 같은 규칙)
  rmSync(path.join(p.lotOut("L3"), "wiki", "overview.md"));
  const secret = path.join(p.lotOut("L3"), "..", "secret.md");
  writeFileSync(secret, "SECRET");
  try { symlinkSync(secret, path.join(p.lotOut("L3"), "wiki", "overview.md"), "file"); } catch { return; } // file symlinks need a privilege on Windows
  assert.match((await m.send("p1", s.id, "c")).text, /^echo: \[lot 현황 요약\]\nOLD-SUMMARY\n/);
});

test("세션 생성 후 목록에 보임", async () => {
  const { mk } = setup();
  const m = mk("s1");
  await m.start();
  const a = await m.create({ ...plain(), name: "A" });
  await sleep(5);
  const b = await m.create(plain());
  assert.equal(a.owner, "u1");
  assert.equal(a.name, "A");
  const list = await m.list("p1");
  assert.deepEqual(list.map((s) => s.id), [a.id, b.id]);
  assert.deepEqual(await m.get("p1", a.id), a);
  assert.deepEqual(await m.list("none"), []);
});

test("send가 답을 돌려주고 lastUsedAt이 갱신됨", async () => {
  const { mk } = setup();
  const m = mk("s1");
  await m.start();
  const s = await m.create(plain());
  await sleep(20);
  const r = await m.send("p1", s.id, "hello");
  assert.equal(r.text, "echo: hello");
  const after = await m.get("p1", s.id);
  assert.ok(after.lastUsedAt > s.lastUsedAt);
  assert.equal(after.createdAt, s.createdAt);
  assert.equal(m.activeCount, 1);
});

test("프로파일 agent 폴더를 로컬로 복사해 쓰고 NFS 원본에는 쓰지 않음", async () => {
  const { mk, prof, localRunDir } = setup();
  const m = mk("s1");
  await m.start();
  const before = tree(path.join(prof, "agent"));
  const s = await m.create({ profile: "p1", owner: "u", lot: "L9" });
  await m.send("p1", s.id, "x");
  const local = path.join(localRunDir, "p1", s.id, "agent");
  assert.equal(readFileSync(path.join(local, "marker.txt"), "utf8"), "marker");
  assert.ok(existsSync(path.join(local, "skills")));
  assert.deepEqual(tree(path.join(prof, "agent")), before);
  await m.stop();
  assert.equal(existsSync(path.join(localRunDir, "p1", s.id)), false);
});

test("남이 임대를 잡은 세션은 NotOwnerError와 그 주소, 상대가 내려가면 인수", async () => {
  const { mk } = setup();
  const m1 = mk("s1"), m2 = mk("s2");
  await m1.start(); await m2.start();
  const s = await m1.create(plain());
  await m1.send("p1", s.id, "a");
  const err = await m2.send("p1", s.id, "b").catch((e) => e);
  assert.ok(err instanceof NotOwnerError);
  assert.equal(err.statusCode, 409);
  assert.equal(err.ownerAddr, "s1:1");
  assert.ok(!err.message.includes("s1:1"), err.message); // the address never rides in the message
  await assert.rejects(m2.history("p1", s.id), NotOwnerError);
  assert.equal((await m2.get("p1", s.id)).id, s.id);
  await m1.stop();
  assert.equal((await m2.send("p1", s.id, "c")).text, "echo: c");
});

test("두 관리자가 같은 세션에 동시에 send하면 하나만 프로세스를 띄움", async () => {
  const { mk, pids } = setup();
  const m1 = mk("s1"), m2 = mk("s2");
  const s = await m1.create(plain());
  const res = await Promise.allSettled([m1.send("p1", s.id, "x"), m2.send("p1", s.id, "y")]);
  const ok = res.filter((r) => r.status === "fulfilled");
  const bad = res.filter((r): r is PromiseRejectedResult => r.status === "rejected");
  assert.equal(ok.length, 1);
  assert.equal(bad.length, 1);
  assert.ok(bad[0].reason instanceof NotOwnerError);
  assert.equal(pids.length, 1);
});

test("상한을 넘으면 BusyError이고 임대를 남기지 않음, 쉬면 슬롯이 비어 새 세션이 시작됨", async () => {
  const { mk, p } = setup({ idleTimeoutSec: 1 });
  const m = mk("s1", { maxActive: 1 });
  await m.start();
  const a = await m.create(plain()), b = await m.create(plain());
  await m.send("p1", a.id, "x");
  const err = await m.send("p1", b.id, "y").catch((e) => e);
  assert.ok(err instanceof BusyError);
  assert.equal(err.statusCode, 503);
  assert.equal(await readLease(leaseFile(p, b.id)), null);
  assert.equal(m.activeCount, 1);
  await until(() => m.activeCount === 0, 6000);
  assert.equal((await m.send("p1", b.id, "z")).text, "echo: z");
  assert.equal(await readLease(leaseFile(p, a.id)), null);
});

async function takeOver(p: ReturnType<typeof paths>, id: string) {
  const dir = p.sessionDir("p1", id);
  const top = Math.max(...readdirSync(dir).map((f) => Number(/^lease\.json\.(\d+)$/.exec(f)?.[1] ?? 0)));
  writeFileSync(path.join(dir, `lease.json.${top}`), JSON.stringify({ owner: "other", addr: "o:1", expiresAt: Date.now() + 60_000 }));
}

test("임대 갱신에 실패하면 프로세스를 내림", async () => {
  const { mk, p, pids } = setup();
  const m = mk("s1");
  await m.start();
  const s = await m.create(plain());
  await m.send("p1", s.id, "x");
  assert.equal(m.activeCount, 1);
  await takeOver(p, s.id);
  await until(() => m.activeCount === 0);
  await until(() => !alive(pids[0]));
});

test("renewLease가 예외를 던져도 프로세스를 내림", async () => {
  let boom = false;
  const { mk, pids } = setup();
  const m = mk("s1", { _renew: async () => { if (boom) throw new Error("EIO"); return true; } });
  await m.start();
  const s = await m.create(plain());
  await m.send("p1", s.id, "x");
  boom = true;
  await until(() => m.activeCount === 0);
  await until(() => !alive(pids[0]));
});

test("갱신이 잠깐 예외를 던져도(NFS 순간 오류) 다시 성공하면 프로세스가 살아 있음", async () => {
  // A long ttl puts the fence far away (55 s), so a stalled machine cannot make it fire; the test counts renew attempts instead of sleeping a fixed time.
  let boom = 0, failed = 0, okAfter = 0;
  const { mk, pids } = setup();
  const m = mk("s1", { leaseTtlMs: 60_000, _renew: async (...a) => {
    if (boom-- > 0) { failed++; throw new Error("EIO"); }
    if (failed >= 2) okAfter++;
    return renewLease(...a);
  } });
  await m.start();
  const s = await m.create(plain());
  await m.send("p1", s.id, "x");
  boom = 2; // two failed renews, then renews succeed again
  await until(() => okAfter >= 2, 10_000); // two successes after the failures: the fence has run in between
  assert.equal(failed, 2);
  assert.equal(m.activeCount, 1);
  assert.ok(alive(pids[0]));
});

test("갱신이 멈춰 돌아오지 않으면 만료 전에 프로세스를 내림", async () => {
  let hang = false;
  const { mk, pids } = setup();
  const m = mk("s1", { leaseTtlMs: 2000, _renew: () => (hang ? new Promise<boolean>(() => {}) : Promise.resolve(true)) });
  await m.start();
  const s = await m.create(plain());
  await m.send("p1", s.id, "x");
  const t = Date.now();
  hang = true;
  await until(() => m.activeCount === 0);
  assert.ok(Date.now() - t < 4000, "fence fired within 4s (ttl 2s plus up to one 1s check interval of slack); this proves the hang is detected, not a strict pre-expiry bound");
  await until(() => !alive(pids[0]));
});

test("remove 후 get은 404, 활성 프로세스도 남지 않음", async () => {
  const { mk, p, pids } = setup();
  const m = mk("s1");
  await m.start();
  const s = await m.create(plain());
  await m.send("p1", s.id, "x");
  assert.ok(alive(pids[0]));
  await m.remove("p1", s.id);
  await until(() => !alive(pids[0]));
  assert.equal(m.activeCount, 0);
  assert.equal(existsSync(p.sessionDir("p1", s.id)), false);
  const err = await m.get("p1", s.id).catch((e) => e);
  assert.ok(err instanceof NotFoundError);
  assert.equal(err.statusCode, 404);
  await assert.rejects(m.send("p1", s.id, "x"), NotFoundError);
  await assert.rejects(m.remove("p1", s.id), NotFoundError);
  await sleep(700); // renew ticks must not resurrect the folder
  assert.equal(existsSync(p.sessionDir("p1", s.id)), false);
});

test("이름에 ..이 있으면 400", async () => {
  const { mk } = setup();
  const m = mk("s1");
  const s = await m.create(plain());
  for (const call of [
    () => m.get("p1", ".."), () => m.get("../p1", s.id), () => m.send("p1", "a..b", "x"),
    () => m.list("../x"), () => m.remove("p1", "../.."),
    () => m.create({ profile: "p1", owner: "u", lot: "../x" }),
  ]) {
    const e = await call().catch((x: any) => x);
    assert.equal(e.statusCode, 400);
  }
});

test("stop은 임대와 servers 파일을 지움", async () => {
  const { mk, p, pids } = setup();
  const m = mk("s1");
  await m.start();
  const file = path.join(p.serversDir, "s1.json");
  const info = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(info.addr, "s1:1");
  assert.equal(info.active, 0);
  const s = await m.create(plain());
  await m.send("p1", s.id, "x");
  assert.notEqual(await readLease(leaseFile(p, s.id)), null);
  await sleep(400);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).active, 1);
  await m.stop();
  assert.equal(existsSync(file), false);
  assert.equal(await readLease(leaseFile(p, s.id)), null);
  assert.equal(alive(pids[0]), false);
  assert.equal(m.activeCount, 0);
});

test("임대를 잃은 직후 시작하는 send가 임대 없는 프로세스를 남기지 않음", async () => {
  const { mk, pids } = setup();
  const m = mk("s1", { renewMs: 5, _renew: async () => false });
  await m.start();
  const ids = await Promise.all(Array.from({ length: 8 }, () => m.create(plain())));
  await Promise.allSettled(ids.map((s) => m.send("p1", s.id, "x")));
  await sleep(300);
  assert.equal(m.activeCount, 0);
  for (const pid of pids) await until(() => !alive(pid));
});

test("send와 remove가 동시에 와도 프로세스가 남지 않고 폴더가 지워짐", async () => {
  const { mk, pids, p } = setup();
  const m = mk("s1");
  await m.start();
  const s = await m.create(plain());
  const sent = m.send("p1", s.id, "x").catch((e) => e);
  await m.remove("p1", s.id);
  await sent;
  await sleep(300);
  for (const pid of pids) await until(() => !alive(pid));
  assert.equal(m.activeCount, 0);
  assert.equal(existsSync(p.sessionDir("p1", s.id)), false);
});

test("서로 다른 세션의 첫 send가 동시에 오면 상한 1에서 하나만 시작", async () => {
  const { mk, pids } = setup();
  const m = mk("s1", { maxActive: 1 });
  await m.start();
  const a = await m.create(plain()), b = await m.create(plain());
  const res = await Promise.allSettled([m.send("p1", a.id, "x"), m.send("p1", b.id, "y")]);
  assert.equal(res.filter((r) => r.status === "fulfilled").length, 1);
  const bad = res.filter((r): r is PromiseRejectedResult => r.status === "rejected");
  assert.equal(bad.length, 1);
  assert.ok(bad[0].reason instanceof BusyError);
  assert.equal(pids.length, 1);
  // a follow-up to the session that owns the slot is not Busy on a full server
  const okId = res[0].status === "fulfilled" ? a.id : b.id;
  assert.equal((await m.send("p1", okId, "again")).text, "echo: again");
});

test("host:port 서버 id는 servers 파일 이름에서 :를 _로 바꿈 (NTFS)", async () => {
  const { mk, p } = setup();
  const m = mk("h:8081");
  await m.start();
  assert.deepEqual(readdirSync(p.serversDir), ["h_8081.json"]);
  assert.equal(JSON.parse(readFileSync(path.join(p.serversDir, "h_8081.json"), "utf8")).addr, "h:8081:1");
  await m.stop();
  assert.deepEqual(readdirSync(p.serversDir), []);
});

test("stop 중 servers 파일 갱신이 겹쳐도 파일이 남지 않음", async () => {
  const { mk, p } = setup();
  for (let i = 0; i < 15; i++) {
    const m = mk("s1", { renewMs: 5 });
    await m.start();
    await sleep(3 + (i % 5));
    await m.stop();
    assert.equal(existsSync(path.join(p.serversDir, "s1.json")), false);
  }
});

test("프로세스가 내려가는 중인 세션에 보내도 가득 찬 서버에서 BusyError가 아님", async () => {
  const { mk, ctl } = setup({ idleTimeoutSec: 1 });
  const m = mk("s1", { maxActive: 1 });
  await m.start();
  const s = await m.create(plain());
  await m.send("p1", s.id, "x");
  ctl.stopDelayMs = 1500;
  await until(() => ctl.stopping, 5000); // idle timer fired, stop in progress, onIdle not yet called
  assert.equal(m.activeCount, 1);
  ctl.stopDelayMs = 0;
  assert.equal((await m.send("p1", s.id, "again")).text, "echo: again");
});

test("I1: stop() 뒤에는 모든 작업이 503 server is stopping", async () => {
  const { mk } = setup();
  const m = mk("s1");
  await m.start();
  const s = await m.create(plain());
  await m.stop();
  const ops: [string, () => Promise<unknown>][] = [
    ["send", () => m.send("p1", s.id, "x")], ["history", () => m.history("p1", s.id)], ["abort", () => m.abort("p1", s.id)],
    ["remove", () => m.remove("p1", s.id)], ["create", () => m.create(plain())],
    ["list", () => m.list("p1")], ["get", () => m.get("p1", s.id)],
  ];
  for (const [name, op] of ops) {
    const err: any = await op().catch((e) => e);
    assert.equal(err?.statusCode, 503, name);
    assert.equal(err.message, "server is stopping", name);
  }
});

test("I1: acquire가 진행 중일 때 stop()하면 그 작업은 503이고 프로세스·임대가 남지 않음", async () => {
  const { mk, p, pids } = setup();
  const m = mk("s1");
  await m.start();
  const s = await m.create(plain());
  const run = m.send("p1", s.id, "x").catch((e) => e); // acquire is in flight when stop() starts
  const st = m.stop();
  const err: any = await run;
  await st;
  assert.equal(err?.statusCode, 503);
  assert.equal(err.message, "server is stopping");
  assert.equal(m.activeCount, 0);
  const lease = await readLease(leaseFile(p, s.id));
  assert.ok(lease === null || lease.expiresAt <= Date.now(), "no lease with a future expiry");
  for (const pid of pids) assert.equal(alive(pid), false);
});

test("I6: start()는 이전 실행이 남긴 로컬 폴더를 비우고 폴더를 0700으로 만듦", async () => {
  const { mk, localRunDir } = setup();
  const stale = path.join(localRunDir, "p1", "old", "agent");
  mkdirSync(stale, { recursive: true });
  writeFileSync(path.join(localRunDir, ".agent-run-dir"), "");
  writeFileSync(path.join(stale, "models.json"), "{\"apiKey\":\"secret\"}");
  const m = mk("s1");
  await m.start();
  assert.equal(existsSync(path.join(stale, "models.json")), false);
  assert.deepEqual(readdirSync(localRunDir), [".agent-run-dir"]);
  if (process.platform !== "win32") assert.equal(statSync(localRunDir).mode & 0o777, 0o700);
});

test("R2: 이미 있던 0755 폴더도 start()가 0700으로 바꿈", { skip: process.platform === "win32" }, async () => {
  const { mk, localRunDir } = setup();
  mkdirSync(localRunDir, { mode: 0o755 });
  chmodSync(localRunDir, 0o755);
  await mk("s1").start();
  assert.equal(statSync(localRunDir).mode & 0o777, 0o700);
});

test("R3: 거부된 폴더의 권한은 바뀌지 않음", { skip: process.platform === "win32" }, async () => {
  const { mk, localRunDir } = setup();
  mkdirSync(localRunDir, { mode: 0o755 });
  chmodSync(localRunDir, 0o755);
  writeFileSync(path.join(localRunDir, "precious.txt"), "x");
  await assert.rejects(mk("s1").start(), /refusing to clear it/);
  assert.equal(statSync(localRunDir).mode & 0o777, 0o755);
});

test("R3: 상대 경로 LOCAL_RUN_DIR은 거부", async () => {
  const { mk } = setup();
  await assert.rejects(mk("s1", { localRunDir: "rel/run" }).start(), /LOCAL_RUN_DIR must be an absolute path/);
});

test("R3: 비어 있지 않고 표식이 없는 폴더는 지우지 않고 거부, 없거나 빈 폴더는 표식을 만듦", async () => {
  const { mk, localRunDir } = setup();
  mkdirSync(localRunDir, { recursive: true });
  const keep = path.join(localRunDir, "precious.txt");
  writeFileSync(keep, "x");
  await assert.rejects(mk("s1").start(), /is not empty and has no \.agent-run-dir marker; refusing to clear it/);
  assert.equal(existsSync(keep), true);
  rmSync(keep);
  await mk("s1").start(); // empty folder: adopted
  assert.deepEqual(readdirSync(localRunDir), [".agent-run-dir"]);
  const fresh = setup(); // missing folder: created
  await fresh.mk("s1").start();
  assert.deepEqual(readdirSync(fresh.localRunDir), [".agent-run-dir"]);
});

test("R1: stop()이 멈춘 acquire를 기다리는 동안에도 보유 중인 임대를 갱신함", async () => {
  let renews = 0;
  const { mk, p } = setup();
  const m = mk("s1", { leaseTtlMs: 1000, renewMs: 100, _renew: async (...a) => { renews++; return renewLease(...a); } });
  await m.start();
  const a = await m.create(plain()), b = await m.create(plain());
  await m.send("p1", a.id, "x"); // a is held with a live process
  let release!: () => void; // b's acquire hangs until released
  const gate = new Promise<void>((r) => (release = r));
  const mm = m as any;
  const orig = mm.doAcquire.bind(mm);
  mm.doAcquire = async (...args: any[]) => { await gate; return orig(...args); };
  const hung = m.send("p1", b.id, "y").catch((e) => e);
  await sleep(20);
  const st = m.stop();
  const before = renews;
  await sleep(500); // several renew intervals while stop() waits
  const during = renews;
  release(); // always unblock stop(), even if an assertion below fails
  assert.ok(during > before, `held lease renewed during stop (renews ${before} -> ${during})`);
  await st; await hung;
  assert.equal(await readLease(leaseFile(p, a.id)), null);
});

test("M8: 임대를 잃으면 유예 없이(0) 프로세스를 내림", async () => {
  const { mk, p, ctl, pids } = setup();
  const m = mk("s1");
  await m.start();
  const s = await m.create(plain());
  await m.send("p1", s.id, "x");
  await takeOver(p, s.id);
  await until(() => m.activeCount === 0);
  await until(() => !alive(pids[0]));
  assert.deepEqual(ctl.graces, [0]);
});

test("I4: shell 도구를 컨테이너 없이 허용한 프로파일은 프로세스가 뜰 때마다 경고 한 줄", async () => {
  const { mk, prof } = setup({ idleTimeoutSec: 600 });
  writeFileSync(path.join(prof, "profile.json"), JSON.stringify({
    agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake", tools: ["read", "bash"], allowShellWithoutContainer: true,
  }));
  const logs: string[] = [];
  const m = mk("s1", { log: (w) => logs.push(w) });
  await m.start();
  const s = await m.create(plain());
  await m.send("p1", s.id, "a");
  await m.send("p1", s.id, "b"); // process is gone between calls (idle drop), so each send starts a new one
  const line = `session p1/${s.id} started with shell tools and no container`;
  assert.ok(logs.length >= 1 && logs.every((l) => l === line), JSON.stringify(logs));
  const plainProfile = setup();
  writeFileSync(path.join(plainProfile.prof, "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake" }));
  const logs2: string[] = [];
  const m2 = plainProfile.mk("s2", { log: (w) => logs2.push(w) });
  await m2.start();
  await m2.send("p1", (await m2.create(plain())).id, "a");
  assert.deepEqual(logs2, []);
});

test("새 세션의 Pi 파일은 pi/ 아래에 생기고 meta에 filesDir가 적힘", async () => {
  const { mk, p } = setup();
  const m = mk("s1");
  await m.start();
  const s = await m.create(plain());
  assert.equal(s.filesDir, "pi");
  await m.send("p1", s.id, "hello");
  const dir = p.sessionDir("p1", s.id);
  assert.equal(readdirSync(path.join(dir, "pi")).filter((f) => f.endsWith(".jsonl")).length, 1);
  assert.equal(readdirSync(dir).some((f) => f.endsWith(".jsonl")), false);
});

test("filesDir 없는 기존 세션(kind 필드가 남아 있어도)은 그대로 동작", async () => {
  const { mk, p } = setup();
  const m = mk("s1");
  await m.start();
  const id = "legacy1";
  const dir = p.sessionDir("p1", id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ id, profile: "p1", kind: "base", owner: "u1", createdAt: "2026-01-01T00:00:00.000Z", lastUsedAt: "2026-01-01T00:00:00.000Z" }));
  writeFileSync(path.join(dir, `1_${id}.jsonl`), JSON.stringify({ role: "user", content: "old" }) + "\n");
  assert.ok(JSON.stringify(await m.history("p1", id)).includes("old"));
  await m.send("p1", id, "new");
  assert.equal(readdirSync(dir).filter((f) => f.endsWith(".jsonl")).length, 1);
  assert.equal(existsSync(path.join(dir, "pi")), false);
});

test("느린 servers 파일 쓰기가 갱신 주기보다 길어도 동시에 하나만 진행됨, stop은 진행 중 쓰기를 기다림", async () => {
  const { mk, p } = setup();
  let inFlight = 0, maxInFlight = 0, started = 0, finished = 0;
  const m = mk("s1", {
    renewMs: 5,
    _beforeServerWrite: async () => {
      inFlight++; started++; maxInFlight = Math.max(maxInFlight, inFlight);
      await sleep(60);
      inFlight--; finished++;
    },
  });
  await m.start();
  await sleep(250);
  assert.equal(maxInFlight, 1);
  await m.stop();
  assert.equal(inFlight, 0);
  assert.equal(finished, started);
  assert.equal(existsSync(path.join(p.serversDir, "s1.json")), false);
});

test("LOG_ROOT는 절대 경로이고 NFS agent 폴더·LOCAL_RUN_DIR와 겹치면 기동을 거부", async () => {
  const base = mkdtempSync(path.join(tmpdir(), "lr-test-"));
  dirs.push(base);
  const nfs = path.join(base, "data", "nfs"), run = path.join(base, "run");
  const bad = (logRoot: string, nfsRoot = nfs, localRunDir = run) => assert.throws(() => assertLogRootSeparate(logRoot, nfsRoot, localRunDir), /LOG_ROOT/);
  bad("relative/logs");
  bad(path.join(base, "data"));                    // contains NFS_ROOT/agent
  bad(path.join(nfs, "agent"));                    // equal
  bad(path.join(nfs, "agent", "lots"));            // inside
  bad(path.join(base, "run", "logs"));             // inside LOCAL_RUN_DIR
  bad(base);                                       // contains both
  assert.doesNotThrow(() => assertLogRootSeparate(path.join(base, "logs"), nfs, run));
  assert.doesNotThrow(() => assertLogRootSeparate(path.join(nfs, "logs"), nfs, run)); // sibling of agent/
  if (process.platform !== "win32") {
    symlinkSync(path.join(nfs, "agent"), path.join(base, "link"), "dir");
    mkdirSync(path.join(nfs, "agent"), { recursive: true });
    bad(path.join(base, "link"));
  }
  const st = setup();
  const m = st.mk("s1", { logRoot: path.dirname(st.nfsRoot) }); // contains NFS_ROOT/agent
  await assert.rejects(m.start(), /LOG_ROOT/);
});

const twoModels = (prof: string, ids = ["fake", "m2"]) =>
  writeFileSync(path.join(prof, "agent", "models.json"), JSON.stringify({ providers: { internal: { baseUrl: "x", apiKey: "k", models: ids.map((id) => ({ id })) } } }));

test("setModel: meta에 기록되고 다음 시작의 --model이 됨", async () => {
  const { mk, prof, pids } = setup();
  twoModels(prof);
  const m = mk("s1");
  await m.start();
  const s = await m.create(plain());
  const meta = await m.setModel("p1", s.id, "internal/m2");
  assert.equal(meta.model, "internal/m2");
  assert.equal(pids.length, 0); // no process for a switch alone
  assert.equal((await m.get("p1", s.id)).model, "internal/m2");
  assert.equal((await m.send("p1", s.id, "__model__")).text, "model: internal/m2"); // started with --model internal/m2
  // live switch, then a respawn keeps it
  await m.setModel("p1", s.id, "internal/fake");
  assert.equal((await m.send("p1", s.id, "__model__")).text, "model: internal/fake");
  await m.setModel("p1", s.id, "internal/m2");
  process.kill(pids[0]);
  await until(() => !alive(pids[0]));
  await until(() => m.activeCount === 0);
  assert.equal((await m.send("p1", s.id, "__model__")).text, "model: internal/m2");
  assert.equal(pids.length, 2);
  await assert.rejects(m.setModel("p1", s.id, "nomodel"), (e: any) => e.statusCode === 400);
  await assert.rejects(m.setModel("p1", "nope", "internal/m2"), NotFoundError);
});

test("cleanName: 한 줄로 접고 제어문자를 지우고 글자 수(코드 포인트)로 자름", () => {
  assert.equal(cleanName("  안녕\n\t하세요\u0007 ", 40), "안녕 하세요");
  assert.equal(cleanName("a".repeat(41), 40), `${"a".repeat(40)}…`);
  assert.equal(cleanName("😀".repeat(3), 2), "😀😀…");
  assert.equal(cleanName(" \n ", 40), "");
});

test("세션 이름: 첫 메시지로 자동 지정되고 다음 메시지는 바꾸지 않음, rename은 덮어씀", async () => {
  const { mk } = setup();
  const m = mk("s1");
  await m.start();
  const s = await m.create(plain());
  await m.send("p1", s.id, `  첫 질문입니다\n${"x".repeat(60)}`);
  assert.equal((await m.get("p1", s.id)).name, `첫 질문입니다 ${"x".repeat(32)}…`);
  await m.send("p1", s.id, "두 번째");
  assert.equal((await m.get("p1", s.id)).name, `첫 질문입니다 ${"x".repeat(32)}…`);
  const named = await m.create({ ...plain(), name: "정한 이름" });
  await m.send("p1", named.id, "hello");
  assert.equal((await m.get("p1", named.id)).name, "정한 이름");
  const b = await m.create({ profile: "p1", owner: "u1", lot: "L7" });
  await m.send("p1", b.id, "hello");
  assert.equal((await m.get("p1", b.id)).name, "hello");

  const r = await m.rename("p1", s.id, "  새\n이름 ");
  assert.equal(r.name, "새 이름");
  await m.send("p1", s.id, "세 번째");
  assert.equal((await m.get("p1", s.id)).name, "새 이름");
  await assert.rejects(m.rename("p1", s.id, " \n"), (e: any) => e.statusCode === 400);
  await assert.rejects(m.rename("p1", "nope", "x"), NotFoundError);
  assert.equal((await m.get("p1", s.id)).name, "새 이름");
});

test("프로파일 models.json에서 빠진 모델은 기본 모델로 시작", async () => {
  const { mk, prof } = setup();
  twoModels(prof);
  const m = mk("s1");
  await m.start();
  const s = await m.create(plain());
  await m.setModel("p1", s.id, "internal/m2");
  twoModels(prof, ["fake"]);
  assert.equal((await m.send("p1", s.id, "__model__")).text, "model: internal/fake");
  assert.equal((await m.get("p1", s.id)).model, "internal/m2"); // meta is left alone
});

test("set_model 실패 시 meta 불변 (프로파일에도 없는 모델)", async () => {
  const { mk, prof, pids } = setup();
  twoModels(prof);
  const m = mk("s1");
  await m.start();
  const s = await m.create(plain());
  await m.send("p1", s.id, "hi"); // a running process gets the RPC
  await assert.rejects(m.setModel("p1", s.id, "internal/__bad__"), (e: any) => e.statusCode === 502);
  assert.equal((await m.get("p1", s.id)).model, undefined);
  assert.ok(alive(pids[0]));
});

test("I-2: 프로세스가 뜬 뒤 프로파일에 더한 모델은 set_model이 실패해도 기록되고 다음 메시지가 그 모델로 다시 시작", async () => {
  const { mk, prof, pids } = setup();
  twoModels(prof);
  const m = mk("s1");
  await m.start();
  const s = await m.create(plain());
  await m.send("p1", s.id, "hi");
  twoModels(prof, ["fake", "m2", "__bad__"]); // fake-pi refuses "__bad__" like a Pi whose models.json copy predates it
  assert.equal((await m.setModel("p1", s.id, "internal/__bad__")).model, "internal/__bad__");
  await until(() => !alive(pids[0]));
  assert.equal((await m.send("p1", s.id, "__model__")).text, "model: internal/__bad__");
  assert.equal(pids.length, 2);
});

test("I-1: 쉬는 세션에 setModel과 send가 동시에 와도 새 프로세스가 고른 모델로 시작", async () => {
  const { mk, prof } = setup();
  twoModels(prof);
  const m = mk("s1");
  await m.start();
  for (let i = 0; i < 8; i++) {
    const s = await m.create(plain());
    await Promise.all([m.send("p1", s.id, "__model__"), m.setModel("p1", s.id, "internal/m2")]);
    const meta = await m.get("p1", s.id);
    assert.equal(meta.model, "internal/m2");
    assert.equal((await m.send("p1", s.id, "__model__")).text, "model: internal/m2"); // a later turn on the same process
  }
});

test("M-5: 1.5 미만 프로파일은 meta.model이 있어도 기본 모델로 시작", async () => {
  const { mk, prof } = setup();
  twoModels(prof);
  const m = mk("s1");
  await m.start();
  const s = await m.create(plain());
  await m.setModel("p1", s.id, "internal/m2");
  writeFileSync(path.join(prof, "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.4.0", model: "internal/fake" }));
  assert.equal((await m.send("p1", s.id, "__model__")).text, "model: internal/fake");
});

test("턴이 끝나는 순간의 setModel도 meta에 남음(lastUsedAt 쓰기와 겹쳐도 유실 없음)", async () => {
  const { mk, prof } = setup();
  twoModels(prof);
  const m = mk("s1");
  await m.start();
  const s = await m.create(plain());
  await sleep(5);
  for (let i = 0; i < 5; i++) {
    const want = i % 2 ? "internal/fake" : "internal/m2";
    await Promise.all([m.send("p1", s.id, `x${i}`), m.setModel("p1", s.id, want)]);
    const cur = await m.get("p1", s.id);
    assert.equal(cur.model, want);
    assert.ok(cur.lastUsedAt > s.lastUsedAt);
  }
});

test("실제 Pi: set_model 뒤 프로세스를 멈췄다 다시 띄워도 고른 모델로 요청이 감", { skip: !process.env.PI_CLI, timeout: 60_000 }, async () => {
  const { startFakeModel } = await import("../fixtures/fake-model.mjs");
  const fm = await startFakeModel();
  try {
    const { mk, prof } = setup();
    writeFileSync(path.join(prof, "agent", "models.json"), JSON.stringify({ providers: { internal: { baseUrl: fm.baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }, { id: "fake2" }] } } }));
    const m1 = mk("s1", { cliPathFor: () => process.env.PI_CLI! });
    await m1.start();
    const s = await m1.create(plain());
    await m1.send("p1", s.id, "hello");
    assert.equal(fm.lastBody().model, "fake");
    await m1.setModel("p1", s.id, "internal/fake2");
    await m1.send("p1", s.id, "again");
    assert.equal(fm.lastBody().model, "fake2");
    await m1.stop(); // the process goes away
    const m2 = mk("s2", { cliPathFor: () => process.env.PI_CLI! });
    await m2.start();
    await m2.send("p1", s.id, "after restart");
    assert.equal(fm.lastBody().model, "fake2");
    await m2.stop();
    // idle switch: only meta changes (the session file still ends on fake2), so the next start must follow --model
    const m3 = mk("s3", { cliPathFor: () => process.env.PI_CLI! });
    await m3.start();
    await m3.setModel("p1", s.id, "internal/fake");
    await m3.send("p1", s.id, "idle switch");
    assert.equal(fm.lastBody().model, "fake");
    await m3.stop();
  } finally { await fm.close(); }
});

test("턴이 끝나면 usage/<월>-<서버>.jsonl에 한 줄(프로파일·세션·사용자·토큰·비용·%), meta.json에 contextPct", async () => {
  const { mk, p } = setup();
  const m = mk("host:8081");
  await m.start();
  const s = await m.create(plain());
  await m.send("p1", s.id, "hello", { subject: "홍길동" });
  await assert.rejects(m.send("p1", s.id, "__modelerror__"), (e: any) => e.statusCode === 502); // tokens were spent: recorded too
  await m.send("p1", s.id, "again"); // no subject: "-"
  await m._usageFlush();
  const files = readdirSync(p.usageDir);
  assert.deepEqual(files, [`${new Date().toISOString().slice(0, 7)}-host_8081.jsonl`]);
  const lines = readFileSync(path.join(p.usageDir, files[0]), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, 3);
  const { at, ...rest } = lines[0];
  assert.ok(Math.abs(Date.parse(at) - Date.now()) < 60_000);
  assert.deepEqual(rest, { profile: "p1", sessionId: s.id, subject: "홍길동", inputTokens: 100, outputTokens: 10, cost: 0.001, contextPct: 12.3 });
  assert.deepEqual(lines.map((l) => l.subject), ["홍길동", "-", "-"]);
  assert.equal((await m.get("p1", s.id)).contextPct, 12.3);
  // M6: another model may have another context window, so a switch clears the old percentage
  assert.equal((await m.setModel("p1", s.id, "internal/other")).contextPct, undefined);
  assert.equal((await m.get("p1", s.id)).contextPct, undefined);
});

test("usage 폴더에 쓸 수 없어도 응답은 성공하고 경고만", async () => {
  const { mk, p } = setup();
  const warnings: string[] = [];
  const m = mk("s1", { log: (w) => warnings.push(w) });
  await m.start();
  writeFileSync(p.usageDir, "not a folder"); // mkdir/append fail on every platform
  const s = await m.create(plain());
  assert.equal((await m.send("p1", s.id, "hello")).text, "echo: hello");
  assert.equal((await m.send("p1", s.id, "again")).text, "echo: again");
  await m._usageFlush();
  assert.equal(warnings.filter((w) => w.startsWith("usage write failed")).length, 1); // at most one warning a minute
  assert.equal((await m.get("p1", s.id)).contextPct, 12.3);
});

test("같은 serverId(ADVERTISE_ADDR)로 이미 도는 서버가 있으면 시작을 거부하고, 그 서버의 실행 폴더는 건드리지 않음", async () => {
  const { mk, localRunDir } = setup();
  const m1 = mk("s1");
  await m1.start();
  const s = await m1.create(plain());
  await m1.send("p1", s.id, "x");
  const before = readdirSync(path.join(localRunDir, "p1"));
  await assert.rejects(mk("s1").start(), /ADVERTISE_ADDR must be unique/);
  assert.deepEqual(readdirSync(path.join(localRunDir, "p1")), before);
  assert.equal(m1.activeCount, 1);
});

test("죽은 앞 프로세스가 남긴 새 서버 파일은 갱신이 멈춘 것을 확인한 뒤 시작을 막지 않음", async () => {
  const { mk, p } = setup();
  mkdirSync(p.serversDir, { recursive: true });
  writeFileSync(path.join(p.serversDir, "s1.json"), JSON.stringify({ addr: "s1:1", active: 3, updatedAt: new Date().toISOString(), boot: "old" }));
  const t0 = Date.now();
  await mk("s1").start();
  assert.ok(Date.now() - t0 >= 500, `waited ${Date.now() - t0} ms`); // two renew intervals (2 x 300 ms)
  assert.equal(JSON.parse(readFileSync(path.join(p.serversDir, "s1.json"), "utf8")).active, 0);
});

test("drain: 쉬는 세션은 바로 놓고, 진행 중인 답은 끝나기를 기다리고, 새 세션은 503", async () => {
  const { mk, p, pids } = setup();
  const m = mk("s1");
  await m.start();
  const idle = await m.create(plain()), busy = await m.create(plain()), fresh = await m.create(plain());
  await m.send("p1", idle.id, "x");
  const running = m.send("p1", busy.id, "__hang__").catch((e) => e);
  await until(() => m.activeCount === 2);
  let done = false;
  const d = m.drain(10_000).then((r) => { done = true; return r; });
  await until(() => !alive(pids[0]));
  // drain() does not await the drop: the process is gone a moment before the lease is released
  for (const t = Date.now(); (await readLease(leaseFile(p, idle.id))) !== null && Date.now() - t < 5000; ) await sleep(25);
  assert.equal(await readLease(leaseFile(p, idle.id)), null); // another server can take it now
  assert.equal(JSON.parse(readFileSync(path.join(p.serversDir, "s1.json"), "utf8")).draining, true);
  await assert.rejects(m.send("p1", fresh.id, "x"), (e: any) => e.statusCode === 503 && /draining/.test(e.message));
  await assert.rejects(m.send("p1", idle.id, "again"), (e: any) => e.statusCode === 503);
  assert.equal(done, false);
  assert.notEqual(await readLease(leaseFile(p, busy.id)), null);
  assert.ok(alive(pids[1]));
  await m.abort("p1", busy.id); // the held session still takes requests; here it ends the answer
  await running;
  assert.equal(await d, true);
  assert.equal(await readLease(leaseFile(p, busy.id)), null);
  assert.equal(m.activeCount, 0);
});

test("drain: 답이 안 끝나면 제한 시간 뒤 false, 끊는 신호가 오면 바로 false", async () => {
  const { mk } = setup();
  const m = mk("s1");
  await m.start();
  const s = await m.create(plain());
  const running = m.send("p1", s.id, "__hang__").catch((e) => e);
  await until(() => m.activeCount === 1);
  assert.equal(await m.drain(200), false);
  const t0 = Date.now();
  assert.equal(await m.drain(10_000, sleep(100)), false);
  assert.ok(Date.now() - t0 < 2000);
  assert.equal(m.activeCount, 1);
  await m.stop();
  await running;
});

test("서버 파일에 저장소 시계와의 차이를 적고, 5초 넘게 다르면 경고", async () => {
  const { mk, p } = setup();
  const file = path.join(p.serversDir, "s1.json");
  const m = mk("s1");
  await m.start();
  await until(() => typeof JSON.parse(readFileSync(file, "utf8")).clockSkewMs === "number");
  assert.ok(Math.abs(JSON.parse(readFileSync(file, "utf8")).clockSkewMs) < 3000);
  await m.stop();
  const logs: string[] = [];
  const real = Date.now;
  Date.now = () => real() + 60_000; // this server's clock runs a minute ahead of the storage
  try {
    const m2 = mk("s1", { log: (w) => logs.push(w) });
    await m2.start();
    await m2.stop();
  } finally { Date.now = real; }
  assert.equal(logs.filter((w) => /clock differs from the storage clock by (5\d|6\d)\.\d s/.test(w)).length, 1, logs.join("\n"));
});

test("drain 뒤 같은 세션의 다음 메시지는 다른 서버가 이어받음", async () => {
  const { mk, p } = setup();
  const m1 = mk("s1"), m2 = mk("s2");
  await m1.start();
  await m2.start();
  const s = await m1.create(plain());
  assert.equal((await m1.send("p1", s.id, "one")).text, "echo: one");
  assert.equal(await m1.drain(5000), true);
  assert.equal(await readLease(leaseFile(p, s.id)), null);
  assert.equal((await m2.send("p1", s.id, "two")).text, "echo: two");
  assert.equal((await readLease(leaseFile(p, s.id)))!.owner, "s2");
});

// Extra paths: folders under their own temp root, outside the fake NFS, log and run folders.
function extraSetup(profileExtra: object = {}) {
  const s = setup();
  const ext = mkdtempSync(path.join(tmpdir(), "sm-extra-"));
  dirs.push(ext);
  const [A, B] = ["a", "b"].map((n) => { mkdirSync(path.join(ext, n)); return realpathSync.native(path.join(ext, n)); });
  const writeProfile = (extra: object) => writeFileSync(path.join(s.prof, "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake", ...extra }));
  writeProfile(profileExtra);
  return { ...s, ext, A, B, roots: [ext], writeProfile };
}

test("extra paths: create는 허용 안 된 프로필 400, 상한 밖 422, 통과하면 입력 그대로 meta에 남김", async () => {
  const { mk, p, roots, A, B, ext, writeProfile } = extraSetup();
  const m = mk("s1", { extraPathRoots: roots });
  await m.start();
  await assert.rejects(m.create({ ...plain(), extraPaths: [{ path: A }] }), (e: any) => e.statusCode === 400 && /does not take session paths/.test(e.message));
  writeProfile({ allowSessionPaths: true });
  await assert.rejects(m.create({ ...plain(), extraPaths: [{ path: path.join(ext, "..") }] }), (e: any) => e.statusCode === 422);
  const s = await m.create({ ...plain(), extraPaths: [{ path: A, write: true }, { path: B }] });
  assert.deepEqual(JSON.parse(readFileSync(path.join(p.sessionDir("p1", s.id), "meta.json"), "utf8")).extraPaths, [{ path: A, write: true }, { path: B }]);
  assert.equal("extraPaths" in (await m.create({ ...plain(), extraPaths: [] })), false);
});

test("extra paths: specFor가 프로필과 세션 경로를 합쳐 allowedRoots와 fileWriteRoots에 넣음", async () => {
  const { mk, specs, roots, A, B, writeProfile } = extraSetup();
  writeProfile({ extraPaths: [{ path: A }], allowSessionPaths: true });
  const m = mk("s1", { extraPathRoots: roots });
  await m.start();
  const s = await m.create({ ...plain(), extraPaths: [{ path: A, write: true }, { path: B }] });
  await m.send("p1", s.id, "x");
  const spec = specs[0]!;
  assert.ok(spec.allowedRoots.includes(A) && spec.allowedRoots.includes(B));
  assert.deepEqual(spec.fileWriteRoots, [path.dirname(spec.sessionDir), A]);
});

test("extra paths: 상한이 빈 관리자는 그 프로필만 422", async () => {
  const { mk, p, A } = extraSetup({ extraPaths: [] });
  mkdirSync(path.join(p.profileDir("p2"), "agent"), { recursive: true });
  writeFileSync(path.join(p.profileDir("p2"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake", extraPaths: [{ path: A }] }));
  const m = mk("s1");
  await m.start();
  const a = await m.create({ profile: "p2", owner: "u1" }), b = await m.create(plain());
  await assert.rejects(m.send("p2", a.id, "x"), (e: any) => e.statusCode === 422);
  assert.equal((await m.send("p1", b.id, "x")).text, "echo: x");
});

test("extra paths: drain 뒤 이어받는 서버에도 같은 경로, 상한이 비면 422", async () => {
  const { mk, specs, roots, A, writeProfile } = extraSetup();
  writeProfile({ allowSessionPaths: true });
  const m1 = mk("s1", { extraPathRoots: roots }), m2 = mk("s2", { extraPathRoots: roots }), m3 = mk("s3");
  for (const m of [m1, m2, m3]) await m.start();
  const s = await m1.create({ ...plain(), extraPaths: [{ path: A }] });
  await m1.send("p1", s.id, "one");
  assert.equal(await m1.drain(5000), true);
  await m2.send("p1", s.id, "two");
  assert.ok(specs[1]!.allowedRoots.includes(A));
  assert.equal(await m2.drain(5000), true);
  await assert.rejects(m3.send("p1", s.id, "three"), (e: any) => e.statusCode === 422);
});

test("extra paths: 지시 줄은 실행 폴더의 SYSTEM.md 또는 APPEND_SYSTEM.md에만 붙고 NFS 원본은 그대로", async () => {
  const { mk, prof, specs, roots, A, writeProfile } = extraSetup();
  writeProfile({ extraPaths: [{ path: A, write: true }] });
  const m = mk("s1", { extraPathRoots: roots });
  await m.start();
  await m.send("p1", (await m.create(plain())).id, "x");
  const lots = path.join(path.dirname(path.dirname(prof)), "lots", "<lot>");
  const got = readFileSync(path.join(specs[0]!.agentDir, "APPEND_SYSTEM.md"), "utf8");
  assert.ok(got.startsWith(`\n\n[lot 자료]\n- ${lots} (lot별 정제 결과`), got); // 모든 세션에 lot 자료 위치를 알린다
  const line = got;
  assert.ok(line.endsWith(`\n[추가 경로]\n- ${A} (읽기와 쓰기)\n쓰기는 세션 폴더와 위의 쓰기 경로 안에서만 한다.\n`));
  assert.equal(readFileSync(path.join(specs[0]!.agentDir, "APPEND_SYSTEM.md"), "utf8"), line);
  assert.equal(existsSync(path.join(prof, "agent", "APPEND_SYSTEM.md")), false);
  writeFileSync(path.join(prof, "agent", "SYSTEM.md"), "base");
  await m.send("p1", (await m.create(plain())).id, "x");
  assert.equal(readFileSync(path.join(specs[1]!.agentDir, "SYSTEM.md"), "utf8"), `base${line}`);
  assert.equal(existsSync(path.join(specs[1]!.agentDir, "APPEND_SYSTEM.md")), false);
  assert.equal(readFileSync(path.join(prof, "agent", "SYSTEM.md"), "utf8"), "base");
  // Pi 1.4: no SYSTEM.md, no append file
  rmSync(path.join(prof, "agent", "SYSTEM.md"));
  writeProfile({ runtimeVersion: "1.4.0", extraPaths: [{ path: A }] });
  await m.send("p1", (await m.create(plain())).id, "x");
  assert.equal(existsSync(path.join(specs[2]!.agentDir, "APPEND_SYSTEM.md")), false);
});

test("extra paths: 세션 경로 허용이 꺼지면 그 세션만 422, 경로 없는 세션은 계속 동작", async () => {
  const { mk, roots, A, writeProfile } = extraSetup();
  writeProfile({ allowSessionPaths: true });
  const m1 = mk("s1", { extraPathRoots: roots }), m2 = mk("s2", { extraPathRoots: roots });
  for (const m of [m1, m2]) await m.start();
  const own = await m1.create({ ...plain(), extraPaths: [{ path: A }] }), none = await m1.create(plain());
  await m1.send("p1", own.id, "one");
  await m1.send("p1", none.id, "one");
  assert.equal(await m1.drain(5000), true);
  writeProfile({ allowSessionPaths: false });
  await assert.rejects(m2.send("p1", own.id, "two"), (e: any) => e.statusCode === 422 && /no longer takes session paths/.test(e.message));
  assert.equal((await m2.send("p1", none.id, "two")).text, "echo: two");
});

test("extra paths: 실행 폴더의 SYSTEM.md를 못 읽으면 시작하지 않음", async () => {
  const { mk, prof, specs, roots, A, writeProfile } = extraSetup();
  writeProfile({ extraPaths: [{ path: A }] });
  mkdirSync(path.join(prof, "agent", "SYSTEM.md")); // readFile fails with EISDIR on every platform
  const m = mk("s1", { extraPathRoots: roots });
  await m.start();
  await assert.rejects(m.send("p1", (await m.create(plain())).id, "x"));
  assert.equal(specs.length, 0);
});

test("extraPathInfo: 정지 뒤에는 거절", async () => {
  const { mk } = extraSetup();
  const m = mk("s1");
  await m.start();
  await m.stop();
  await assert.rejects(m.extraPathInfo("p1"), (e: any) => e.statusCode === 503);
});

test("extraPathInfo: 상한과 세션 경로 허용 여부", async () => {
  const { mk, roots, writeProfile } = extraSetup();
  writeProfile({ allowSessionPaths: true });
  const on = mk("s1", { extraPathRoots: roots }), off = mk("s2");
  assert.deepEqual(await on.extraPathInfo("p1"), { roots, sessionPaths: true, container: false, workspace: false });
  assert.deepEqual(await off.extraPathInfo("p1"), { roots: [], sessionPaths: false, container: false, workspace: false });
});

test("extra paths: a folder whose real path holds the list separator is rejected at create and at start", async () => {
  const { mk, roots, ext, A, writeProfile } = extraSetup();
  const bad = path.join(ext, `x${path.delimiter}y`);
  mkdirSync(bad);
  writeProfile({ allowSessionPaths: true });
  const m = mk("s1", { extraPathRoots: roots });
  await m.start();
  await assert.rejects(m.create({ ...plain(), extraPaths: [{ path: bad, write: true }] }), (e: any) => e.statusCode >= 400 && e.statusCode < 500);
  await assert.rejects(m.create({ ...plain(), extraPaths: [{ path: "." }] }), (e: any) => e.statusCode >= 400 && e.statusCode < 500);
  const s = await m.create({ ...plain(), extraPaths: [{ path: A }] });
  writeProfile({ extraPaths: [{ path: bad, write: true }] });
  await assert.rejects(m.send("p1", s.id, "x"), (e: any) => e.statusCode === 422);
});

test("extra paths: the app folder is forbidden (inside it, or a root containing it)", async () => {
  const { mk, nfsRoot, localRunDir, writeProfile } = extraSetup();
  const appDir = extraForbidden(nfsRoot, "/unused-log", localRunDir).find((f) => existsSync(path.join(f, "src", "agent-server", "path-guard.ts")))!;
  assert.ok(appDir);
  writeProfile({ allowSessionPaths: true });
  const m = mk("s1", { extraPathRoots: [path.dirname(appDir)] });
  await m.start();
  await assert.rejects(m.create({ ...plain(), extraPaths: [{ path: path.join(appDir, "src") }] }), (e: any) => e.statusCode === 422);
  assert.throws(() => parseExtraRoots(path.dirname(appDir), extraForbidden(nfsRoot, "/unused-log", localRunDir)));
});

test("workspace: create 검사 - 옵션 꺼짐 400, lot 400, 상한 없음 422, 밖/없음/상대 4xx", async () => {
  const { mk, roots, ext, A, nfsRoot, writeProfile } = extraSetup();
  const m = mk("s1", { extraPathRoots: roots }), none = mk("s2");
  await m.start();
  await none.start();
  await assert.rejects(m.create({ ...plain(), workspace: A }), (e: any) => e.statusCode === 400 && /does not take a workspace/.test(e.message));
  writeProfile({ sessionWorkspace: true });
  await assert.rejects(m.create({ ...plain(), lot: "L1", workspace: A }), (e: any) => e.statusCode === 400 && /cannot have a lot/.test(e.message));
  await assert.rejects(none.create({ ...plain(), workspace: A }), (e: any) => e.statusCode === 422 && /not enabled/.test(e.message));
  for (const bad of [path.join(ext, ".."), path.join(ext, "nope"), "rel", nfsRoot]) {
    await assert.rejects(m.create({ ...plain(), workspace: bad }), (e: any) => e.statusCode >= 400 && e.statusCode < 500);
  }
});

test("workspace: cwd와 허용 경로, meta는 보낸 그대로, 없는 세션은 그대로", async () => {
  const { mk, p, specs, roots, A, writeProfile } = extraSetup();
  const m = mk("s1", { extraPathRoots: roots });
  await m.start();
  const before = await m.create(plain());
  await m.send("p1", before.id, "x");
  writeProfile({ sessionWorkspace: true });
  const after = await m.create(plain());
  await m.send("p1", after.id, "x");
  const strip = (s: (typeof specs)[number], id: string) => JSON.stringify([s.cwd, s.allowedRoots, s.fileWriteRoots]).split(id).join("ID");
  assert.equal(strip(specs[1]!, after.id), strip(specs[0]!, before.id));
  const w = await m.create({ ...plain(), workspace: A });
  assert.equal(JSON.parse(readFileSync(path.join(p.sessionDir("p1", w.id), "meta.json"), "utf8")).workspace, A);
  await m.send("p1", w.id, "x");
  const spec = specs[2]!, dir = path.dirname(spec.sessionDir);
  assert.equal(spec.cwd, realpathSync.native(A));
  assert.ok(spec.allowedRoots.includes(A) && spec.allowedRoots.includes(dir));
  assert.ok(spec.fileWriteRoots!.includes(A) && spec.fileWriteRoots!.includes(dir));
});

test("workspace: 프로파일 읽기 경로와 같으면 allowedRoots에 한 번, 쓰기로 올림", async () => {
  const { mk, specs, roots, A, writeProfile } = extraSetup();
  writeProfile({ sessionWorkspace: true, extraPaths: [{ path: A }] });
  const m = mk("s1", { extraPathRoots: roots });
  await m.start();
  await m.send("p1", (await m.create({ ...plain(), workspace: A })).id, "x");
  assert.equal(specs[0]!.allowedRoots.filter((r) => r === A).length, 1);
  assert.ok(specs[0]!.fileWriteRoots!.includes(A));
});

test("workspace: 옵션이 꺼지면 시작 422, 실행 폴더를 만들지 않음", async () => {
  const { mk, localRunDir, roots, A, writeProfile } = extraSetup();
  writeProfile({ sessionWorkspace: true });
  const m = mk("s1", { extraPathRoots: roots });
  await m.start();
  const s = await m.create({ ...plain(), workspace: A });
  writeProfile({ sessionWorkspace: false });
  await assert.rejects(m.send("p1", s.id, "x"), (e: any) => e.statusCode === 422 && /no longer takes a workspace/.test(e.message));
  assert.equal(existsSync(path.join(localRunDir, "p1", s.id)), false);
});

test("extraPathInfo: workspace는 옵션과 상한에 따라", async () => {
  const { mk, roots, writeProfile } = extraSetup();
  writeProfile({ sessionWorkspace: true });
  const on = mk("s1", { extraPathRoots: roots }), off = mk("s2");
  assert.equal((await on.extraPathInfo("p1")).workspace, true);
  assert.equal((await off.extraPathInfo("p1")).workspace, false);
  writeProfile({});
  assert.equal((await on.extraPathInfo("p1")).workspace, false);
});

test("workspace: 프로파일 경로 8개와 함께여도 시작하고 cwd는 워크스페이스", async () => {
  const { mk, specs, roots, ext, A, writeProfile } = extraSetup();
  const many = Array.from({ length: 8 }, (_, i) => { const d = path.join(ext, `m${i}`); mkdirSync(d); return { path: d }; });
  writeProfile({ sessionWorkspace: true, extraPaths: many });
  const m = mk("s1", { extraPathRoots: roots });
  await m.start();
  await m.send("p1", (await m.create({ ...plain(), workspace: A })).id, "x");
  assert.equal(specs[0]!.cwd, A);
  assert.equal(specs[0]!.allowedRoots.filter((r) => r === A).length, 1);
});

test("workspace: 만든 뒤 폴더가 지워지면 시작 422, 실행 폴더를 만들지 않음", async () => {
  const { mk, localRunDir, roots, A, writeProfile } = extraSetup();
  writeProfile({ sessionWorkspace: true });
  const m = mk("s1", { extraPathRoots: roots });
  await m.start();
  const s = await m.create({ ...plain(), workspace: A });
  rmSync(A, { recursive: true });
  await assert.rejects(m.send("p1", s.id, "x"), (e: any) => e.statusCode === 422);
  assert.equal(existsSync(path.join(localRunDir, "p1", s.id)), false);
});

test("workspace: 허용 상한 안에 든 금지 구역(앱 폴더)은 거절", async () => {
  const { mk, nfsRoot, localRunDir, writeProfile } = extraSetup();
  const appDir = extraForbidden(nfsRoot, "/unused-log", localRunDir).find((f) => existsSync(path.join(f, "src", "agent-server", "path-guard.ts")))!;
  writeProfile({ sessionWorkspace: true });
  const m = mk("s1", { extraPathRoots: [path.dirname(appDir)] });
  await m.start();
  await assert.rejects(m.create({ ...plain(), workspace: path.join(appDir, "src") }), (e: any) => e.statusCode === 422);
});

// code_at: a fake CodeRepos stands in for the git work.
function codeSetup(profileExtra: object = { codeRepos: ["r1", "gone"] }) {
  const s = extraSetup();
  s.writeProfile(profileExtra);
  const calls: any[] = [];
  let created = true;
  const root = path.join(path.dirname(s.nfsRoot), "codefake");
  const fake = {
    names: async () => ["r1"], atDir: (n: string) => path.join(root, n, "at"), warm: () => {},
    resolve: async (req: any) => { calls.push(req); return { path: "/x", commit: "c", text: "TEXT", created }; },
  };
  const logs: string[] = [];
  return { ...s, fake, calls, logs, setCreated: (v: boolean) => { created = v; } };
}

test("code_at: 프로파일이 고른 저장소만 허용 경로·도구·[코드] 지시로 열린다", async () => {
  const { mk, specs, fake, logs } = codeSetup();
  const m = mk("s1", { codeRepos: fake as any, log: (w) => logs.push(w) });
  await m.start();
  await m.send("p1", (await m.create(plain())).id, "x");
  const sp = specs[0]!;
  assert.ok(sp.allowedRoots.includes(fake.atDir("r1")));
  assert.ok(statSync(fake.atDir("r1")).isDirectory());
  assert.ok(!sp.allowedRoots.some((r) => r.endsWith("repo.git")));
  assert.equal(sp.codeAt!.toolPath, CODE_TOOL_PATH);
  const sys = readFileSync(path.join(sp.agentDir, "APPEND_SYSTEM.md"), "utf8");
  assert.ok(sys.indexOf("[코드]\n읽을 수 있는 저장소: r1\n") > sys.indexOf("[lot 자료]"), sys);
  assert.ok(!sys.includes("gone"));
  assert.ok(logs.some((l) => l.includes("gone")), String(logs));
});

test("code_at: handle은 이 세션의 허용 이름과 mayCreate를 넘기고, 새 폴더 20개 뒤에는 mayCreate가 거짓", async () => {
  const { mk, specs, fake, calls } = codeSetup();
  const m = mk("s1", { codeRepos: fake as any });
  await m.start();
  await m.send("p1", (await m.create(plain())).id, "x");
  const h = specs[0]!.codeAt!.handle, sig = new AbortController().signal;
  assert.equal(await h({ repo: "r1" }, sig), "TEXT");
  assert.deepEqual([calls[0].allowed, calls[0].mayCreate, calls[0].repo], [["r1"], true, "r1"]);
  for (let i = 0; i < 19; i++) await h({ repo: "r1", time: "2026-01-01T00:00:00Z" }, sig);
  await h({ repo: "r1" }, sig);
  assert.deepEqual([calls.length, calls[19].mayCreate, calls[20].mayCreate], [21, true, false]);
});

test("code_at: 문자열이 아닌 repo·time은 resolve에 가기 전에 고정 문구 오류", async () => {
  const { mk, specs, fake, calls } = codeSetup();
  const m = mk("s1", { codeRepos: fake as any });
  await m.start();
  await m.send("p1", (await m.create(plain())).id, "x");
  const h = specs[0]!.codeAt!.handle, sig = new AbortController().signal;
  await assert.rejects(h({ repo: 5 }, sig), /^Error: unknown repository$/);
  await assert.rejects(h({ repo: "r1", time: 5 }, sig), /^Error: time must be ISO 8601 with a time zone$/);
  assert.equal(calls.length, 0);
});

test("code_at: 꺼진 경우(빈 codeRepos, 설정 없음, 아는 이름 없음)는 허용 경로·지시가 그대로", async () => {
  for (const [extra, cfg] of [[{ codeRepos: [] }, true], [{ codeRepos: ["r1"] }, false], [{ codeRepos: ["zzz"] }, true]] as const) {
    const { mk, specs, fake } = codeSetup(extra);
    const m = mk("s1", cfg ? { codeRepos: fake as any } : {});
    await m.start();
    await m.send("p1", (await m.create(plain())).id, "x");
    const sp = specs[0]!;
    assert.equal(sp.codeAt, undefined);
    assert.ok(!sp.allowedRoots.includes(fake.atDir("r1")));
    assert.ok(!readFileSync(path.join(sp.agentDir, "APPEND_SYSTEM.md"), "utf8").includes("[코드]"));
  }
});

test("code_at: at 폴더를 못 만들면 그 저장소만 빠지고 세션은 시작되며, 남은 게 없으면 꺼진 프로파일과 같다", async () => {
  const { mk, specs, fake, logs, A } = codeSetup({ codeRepos: ["r1"] });
  const blocker = path.join(A, "file");
  writeFileSync(blocker, "x");
  const bad = { ...fake, atDir: () => path.join(blocker, "r1", "at") }; // parent is a file: mkdir fails
  const m = mk("s1", { codeRepos: bad as any, log: (w) => logs.push(w) });
  await m.start();
  assert.equal((await m.send("p1", (await m.create(plain())).id, "x")).text, "echo: x");
  const sp = specs[0]!;
  assert.equal(sp.codeAt, undefined);
  assert.ok(!sp.allowedRoots.includes(bad.atDir()));
  assert.ok(!readFileSync(path.join(sp.agentDir, "APPEND_SYSTEM.md"), "utf8").includes("[코드]"));
  assert.ok(logs.some((l) => l.includes("r1") && l.includes("skipped")), String(logs));
});

test("code_at: 새 폴더 한도 20은 세션 재시작 뒤에도 이어지고, 세션을 지우면 비워진다", async () => {
  const { mk, specs, fake, calls } = codeSetup({ codeRepos: ["r1"], idleTimeoutSec: 1 });
  const m = mk("s1", { codeRepos: fake as any });
  await m.start();
  const s = await m.create(plain());
  await m.send("p1", s.id, "x");
  const sig = new AbortController().signal;
  for (let i = 0; i < 20; i++) await specs[0]!.codeAt!.handle({ repo: "r1" }, sig);
  await until(() => false, 1500).catch(() => {}); // idle drop: the next send starts a new process
  await m.send("p1", s.id, "y");
  assert.equal(specs.length, 2);
  await specs[1]!.codeAt!.handle({ repo: "r1" }, sig);
  assert.equal(calls.at(-1).mayCreate, false);
  await m.remove("p1", s.id);
  const s2 = await m.create({ ...plain(), id: s.id });
  await m.send("p1", s2.id, "z");
  await specs.at(-1)!.codeAt!.handle({ repo: "r1" }, sig);
  assert.equal(calls.at(-1).mayCreate, true);
});

test("code_at: 한도 직전(19)에 동시에 두 번 부르면 mayCreate가 참인 호출은 하나", async () => {
  const { mk, specs, fake, calls } = codeSetup({ codeRepos: ["r1"] });
  const slow = { ...fake, resolve: async (req: any) => { calls.push(req); await sleep(50); return { path: "/x", commit: "c", text: "T", created: true }; } };
  const m = mk("s1", { codeRepos: slow as any });
  await m.start();
  await m.send("p1", (await m.create(plain())).id, "x");
  const h = specs[0]!.codeAt!.handle, sig = new AbortController().signal;
  for (let i = 0; i < 19; i++) await h({ repo: "r1" }, sig);
  calls.length = 0;
  await Promise.all([h({ repo: "r1" }, sig), h({ repo: "r1" }, sig)]);
  assert.deepEqual(calls.map((c) => c.mayCreate).sort(), [false, true]);
});

test("code_at: 시간 초과로 끝난 호출은 슬롯을 쓴 채로 두고, 다른 실패는 돌려준다", async () => {
  for (const [msg, lastMayCreate] of [["timed out", false], ["unknown repository", true]] as const) {
    const { mk, specs, fake, calls } = codeSetup({ codeRepos: ["r1"] });
    let fail = true;
    const flaky = { ...fake, resolve: async (req: any) => { calls.push(req); if (fail) throw new CodeError(msg); return { path: "/x", commit: "c", text: "T", created: false }; } };
    const m = mk("s1", { codeRepos: flaky as any });
    await m.start();
    await m.send("p1", (await m.create(plain())).id, "x");
    const h = specs[0]!.codeAt!.handle, sig = new AbortController().signal;
    for (let i = 0; i < 20; i++) await assert.rejects(h({ repo: "r1" }, sig), new RegExp(msg));
    fail = false;
    await h({ repo: "r1" }, sig);
    assert.equal(calls.at(-1).mayCreate, lastMayCreate, msg);
  }
});

test("code_at: Pi 1.5 미만이고 SYSTEM.md가 없으면 코드 기능을 주지 않고 한 줄 남긴다", async () => {
  const { mk, specs, fake, logs, writeProfile } = codeSetup({ codeRepos: ["r1"] });
  writeProfile({ runtimeVersion: "1.4.0", codeRepos: ["r1"] });
  const m = mk("s1", { codeRepos: fake as any, log: (w) => logs.push(w) });
  await m.start();
  await m.send("p1", (await m.create(plain())).id, "x");
  const sp = specs[0]!;
  assert.equal(sp.codeAt, undefined);
  assert.ok(!sp.allowedRoots.includes(fake.atDir("r1")));
  assert.equal(logs.filter((l) => l.includes("code repositories skipped")).length, 1, String(logs));
  assert.equal(existsSync(fake.atDir("r1")), false);
});

// run_script: a real script root holding bundle b1 inside the extra-path area, so a session path on it must be refused.
function scriptSetup(profileExtra: object = { scripts: ["b1", "gone"] }) {
  const s = extraSetup();
  s.writeProfile(profileExtra);
  const scriptRoot = path.join(s.ext, "scripts");
  mkdirSync(path.join(scriptRoot, "b1"), { recursive: true });
  writeFileSync(path.join(scriptRoot, "b1", "hello.mjs"), `console.log("HELLO " + process.argv.slice(2).join("|") + " " + process.env.AGENT_PROFILE);`);
  writeFileSync(path.join(scriptRoot, "b1", "README.md"), "인사를 출력한다.");
  const logs: string[] = [];
  return { ...s, scriptRoot, logs };
}

test("run_script: 배정되고 폴더가 있는 묶음만 도구·[스크립트] 지시로 열리고, 뿌리는 어떤 허용 경로에도 없다", async () => {
  const { mk, specs, scriptRoot, logs, roots } = scriptSetup();
  const m = mk("s1", { scriptRoot, extraPathRoots: roots, log: (w) => logs.push(w) });
  await m.start();
  await m.send("p1", (await m.create(plain())).id, "x");
  const sp = specs[0]!;
  assert.equal(sp.runScript!.toolPath, SCRIPT_TOOL_PATH);
  const sys = readFileSync(path.join(sp.agentDir, "APPEND_SYSTEM.md"), "utf8");
  assert.ok(sys.indexOf("[스크립트]\n") > sys.indexOf("[lot 자료]"), sys);
  assert.ok(sys.includes("- b1: hello.mjs\n  설명 (README.md):\n  인사를 출력한다."), sys);
  assert.ok(!sys.includes("gone"));
  assert.ok(logs.some((l) => l.includes(`script bundle "gone" skipped`)), String(logs));
  const real = realpathSync.native(scriptRoot);
  for (const r of [...sp.allowedRoots, ...(sp.fileWriteRoots ?? [])]) assert.ok(![scriptRoot, real].some((x) => r.startsWith(x) || x.startsWith(r)), r);
  const out = await sp.runScript!.handle({ bundle: "b1", file: "hello.mjs", args: ["a b", "c"] }, new AbortController().signal);
  assert.match(out, /^종료 코드: 0\n[\s\S]*HELLO a b\|c p1/);
  assert.ok(logs.some((l) => /^run_script profile=p1 session=\S+ bundle=b1 file=hello\.mjs exit=0 ms=\d+$/.test(l)), String(logs));
});

test("run_script: 묶음이 없거나(빈 배정, 모두 없는 폴더) Pi 1.5 미만에 SYSTEM.md가 없으면 도구도 지시도 없다", async () => {
  for (const [extra, warn] of [[{ scripts: [] }, ""], [{ scripts: ["gone"] }, "no such folder"], [{ runtimeVersion: "1.4.0", scripts: ["b1"] }, "script bundles skipped"]] as const) {
    const { mk, specs, scriptRoot, logs } = scriptSetup(extra);
    const m = mk("s1", { scriptRoot, log: (w) => logs.push(w) });
    await m.start();
    await m.send("p1", (await m.create(plain())).id, "x");
    const sp = specs[0]!;
    assert.equal(sp.runScript, undefined, JSON.stringify(extra));
    const f = path.join(sp.agentDir, "APPEND_SYSTEM.md");
    assert.ok(!existsSync(f) || !readFileSync(f, "utf8").includes("[스크립트]"));
    if (warn) assert.equal(logs.filter((l) => l.includes(warn)).length, 1, String(logs));
  }
});

test("run_script: 설정에 scriptRoot가 없으면 scripts가 있는 프로파일도 도구도 지시도 없다", async () => {
  const { mk, specs } = scriptSetup();
  const m = mk("s1");
  await m.start();
  await m.send("p1", (await m.create(plain())).id, "x");
  const sp = specs[0]!;
  assert.equal(sp.runScript, undefined);
  const f = path.join(sp.agentDir, "APPEND_SYSTEM.md");
  assert.ok(!existsSync(f) || !readFileSync(f, "utf8").includes("[스크립트]"));
  assert.deepEqual(await m.scriptBundles(), []);
});

test("run_script: 스크립트 뿌리 안의 추가 경로와 작업 폴더는 422", async () => {
  const { mk, scriptRoot, roots, writeProfile, A } = scriptSetup();
  writeProfile({ scripts: ["b1"], allowSessionPaths: true, sessionWorkspace: true });
  const m = mk("s1", { scriptRoot, extraPathRoots: roots });
  await m.start();
  for (const p of [scriptRoot, path.join(scriptRoot, "b1")]) {
    await assert.rejects(m.create({ ...plain(), extraPaths: [{ path: p }] }), (e: any) => e.statusCode === 422, p);
    await assert.rejects(m.create({ ...plain(), workspace: p }), (e: any) => e.statusCode === 422, p);
  }
  await m.create({ ...plain(), extraPaths: [{ path: A }] }); // the same roots without the script root still work
});

// Library: a fake registry stands in for src/shared/library.ts.
function libSetup(profileExtra: object = {}) {
  const s = codeSetup(profileExtra);
  const out = (n: string) => path.join(s.nfsRoot, "agent", "library", n);
  const cat = (name: string, sourceRoot: string, over: Partial<Category> = {}): Category =>
    ({ name, description: `${name} 설명.`, wiki: false, profiles: [], builtin: false, sourceRoot, outRoot: out(name), ...over });
  const lot: Category = { name: "lot", description: "생산 lot 로그", wiki: true, profiles: [], builtin: true, sourceRoot: s.p.logRoot, outRoot: s.p.lotsRoot };
  const lib = (cats: Category[], sources: string[] = []) => ({ categories: async () => [lot, ...cats], sources: async () => sources });
  return { ...s, out, cat, lib, sysOf: (sp: StartSpec) => readFileSync(path.join(sp.agentDir, "APPEND_SYSTEM.md"), "utf8") };
}

test("library: 볼 수 있는 카테고리만 읽기 경로·결과 폴더·[자료 라이브러리] 묶음으로 열린다", async () => {
  const { mk, specs, A, B, ext, cat, lib, out, sysOf, logs } = libSetup();
  const C = path.join(ext, "c"); mkdirSync(C);
  const m = mk("s1", { library: lib([cat("sc", A, { wiki: true, description: "서버 정기 점검 로그. 서버별 폴더." }), cat("manuals", B, { description: "장비 매뉴얼." }), cat("secret", C, { profiles: ["other"] })]), log: (w) => logs.push(w) });
  await m.start();
  await m.send("p1", (await m.create(plain())).id, "x");
  const sp = specs[0]!, sys = sysOf(sp);
  for (const r of [A, out("sc"), B, out("manuals")]) assert.ok(sp.allowedRoots.includes(r), r);
  assert.ok(!sp.allowedRoots.includes(C) && !sp.allowedRoots.includes(out("secret")));
  assert.ok(![A, B, out("sc"), out("manuals")].some((r) => sp.fileWriteRoots!.includes(r)));
  assert.ok(statSync(out("sc")).isDirectory() && statSync(out("manuals")).isDirectory());
  assert.equal(existsSync(out("secret")), false);
  const block = `\n[자료 라이브러리]\nlot 말고도 아래 자료를 읽을 수 있다. 모두 읽기 전용이다. 항목 목록은 원본 폴더를 ls로 본다.
- sc: 서버 정기 점검 로그. 서버별 폴더.
  원본 ${path.join(A, "<항목>")}, 위키 ${path.join(out("sc"), "<항목>", "wiki")} (index.md부터 읽는다)
- manuals: 장비 매뉴얼.
  원본 ${path.join(B, "<항목>")} (위키 없음)
`;
  assert.ok(sys.includes(block), sys);
  assert.ok(sys.indexOf("[자료 라이브러리]") > sys.indexOf("[lot 자료]") && !sys.includes("secret"));
  assert.equal(logs.length, 0, String(logs));
});

test("library: [코드]와 [추가 경로] 묶음은 [자료 라이브러리] 뒤에 온다", async () => {
  const { mk, specs, A, B, ext, cat, lib, sysOf, fake, writeProfile } = libSetup();
  writeProfile({ codeRepos: ["r1"], extraPaths: [{ path: B }] });
  const m = mk("s1", { library: lib([cat("sc", A)]), codeRepos: fake as any, extraPathRoots: [ext] });
  await m.start();
  await m.send("p1", (await m.create(plain())).id, "x");
  const sys = sysOf(specs[0]!);
  const at = (t: string) => sys.indexOf(t);
  assert.ok(at("[lot 자료]") < at("[자료 라이브러리]") && at("[자료 라이브러리]") < at("[코드]") && at("[코드]") < at("[추가 경로]"), sys);
});

test("library: 위키를 껐지만 결과 폴더에 항목 폴더가 있으면 (갱신 중지), 없으면 (위키 없음)", async () => {
  const { mk, specs, A, B, cat, lib, out, sysOf } = libSetup();
  mkdirSync(path.join(out("old"), "item1", "wiki"), { recursive: true });
  mkdirSync(out("fresh"), { recursive: true });
  writeFileSync(path.join(out("fresh"), "stray.txt"), "x"); // a file is not an item folder
  const m = mk("s1", { library: lib([cat("old", A), cat("fresh", B)]) });
  await m.start();
  await m.send("p1", (await m.create(plain())).id, "x");
  const sys = sysOf(specs[0]!);
  assert.ok(sys.includes(`  원본 ${path.join(A, "<항목>")}, 위키 ${path.join(out("old"), "<항목>", "wiki")} (갱신 중지)\n`), sys);
  assert.ok(sys.includes(`  원본 ${path.join(B, "<항목>")} (위키 없음)\n`), sys);
});

test("library: 없는 source나 못 만드는 결과 폴더는 그 카테고리만 빠지고 log 한 줄, 세션은 시작된다", async () => {
  const { mk, specs, A, B, ext, cat, lib, out, sysOf, logs } = libSetup();
  const blocker = path.join(ext, "file"); writeFileSync(blocker, "x");
  const m = mk("s1", { library: lib([cat("nosrc", path.join(ext, "nowhere")), cat("noout", A, { outRoot: path.join(blocker, "out") }), cat("ok", B)]), log: (w) => logs.push(w) });
  await m.start();
  assert.equal((await m.send("p1", (await m.create(plain())).id, "x")).text, "echo: x");
  const sp = specs[0]!, sys = sysOf(sp);
  assert.ok(sp.allowedRoots.includes(B) && sp.allowedRoots.includes(out("ok")));
  assert.ok(!sp.allowedRoots.includes(A) && !sp.allowedRoots.includes(path.join(ext, "nowhere")));
  assert.ok(sys.includes("- ok:") && !sys.includes("nosrc") && !sys.includes("noout"));
  assert.equal(logs.filter((l) => l.includes("nosrc")).length, 1, String(logs));
  assert.equal(logs.filter((l) => l.includes("noout")).length, 1, String(logs));
});

test("library: 없음, 내장뿐, 볼 수 있는 것 없음이면 허용 경로와 지시가 라이브러리 없는 세션과 같다", async () => {
  const b = libSetup();
  const m0 = b.mk("s0");
  await m0.start();
  await m0.send("p1", (await m0.create(plain())).id, "x");
  const norm = (sp: StartSpec) => sp.allowedRoots.map((r) => r.replace(path.dirname(sp.sessionDir), "S").replace(path.dirname(sp.agentDir), "R")); // session ids differ
  const want = { roots: norm(b.specs[0]!), sys: b.sysOf(b.specs[0]!) };
  for (const [i, lib] of [b.lib([]), b.lib([b.cat("secret", b.A, { profiles: ["other"] })])].entries()) {
    const m = b.mk(`s${i + 1}`, { library: lib });
    await m.start();
    await m.send("p1", (await m.create(plain())).id, "x");
    const sp = b.specs.at(-1)!;
    assert.deepEqual(norm(sp), want.roots);
    assert.equal(b.sysOf(sp), want.sys);
  }
});

test("library: Pi 1.5 미만이고 SYSTEM.md가 없으면 읽기 경로는 받고 묶음은 없으며 log 한 줄", async () => {
  const { mk, specs, A, cat, lib, out, logs, writeProfile, prof } = libSetup();
  writeProfile({ runtimeVersion: "1.4.0" });
  const m = mk("s1", { library: lib([cat("sc", A)]), log: (w) => logs.push(w) });
  await m.start();
  await m.send("p1", (await m.create(plain())).id, "x");
  const sp = specs[0]!;
  assert.ok(sp.allowedRoots.includes(A) && sp.allowedRoots.includes(out("sc")));
  assert.equal(existsSync(path.join(sp.agentDir, "APPEND_SYSTEM.md")), false);
  assert.equal(logs.filter((l) => l.includes("[자료 라이브러리]")).length, 1, String(logs));
  // with a SYSTEM.md the block is written even on Pi < 1.5
  writeFileSync(path.join(prof, "agent", "SYSTEM.md"), "base");
  await m.send("p1", (await m.create(plain())).id, "x");
  assert.ok(readFileSync(path.join(specs[1]!.agentDir, "SYSTEM.md"), "utf8").includes("[자료 라이브러리]"));
});

test("library: 등록된 source(또는 그 하위)는 추가 경로와 워크스페이스로 줄 수 없다(422)", async () => {
  const { mk, A, B, writeProfile, cat, lib, ext } = libSetup({ allowSessionPaths: true, sessionWorkspace: true });
  const sub = path.join(A, "sub"); mkdirSync(sub);
  const m = mk("s1", { extraPathRoots: [ext], library: lib([cat("sc", A)], [A]) });
  await m.start();
  const is422 = (e: any) => e.statusCode === 422 && /not an existing directory inside an allowed root/.test(e.message);
  for (const p of [A, sub]) {
    await assert.rejects(m.create({ ...plain(), extraPaths: [{ path: p }] }), is422);
    await assert.rejects(m.create({ ...plain(), workspace: p }), is422);
  }
  const ok = await m.create({ ...plain(), extraPaths: [{ path: B }] });
  // a profile path that sits on a source is refused at start
  writeProfile({ allowSessionPaths: true, extraPaths: [{ path: sub }] });
  await assert.rejects(m.send("p1", ok.id, "x"), is422);
});

// Library with the real registry reader on temp folders.
function realLibSetup(profileExtra: object = { allowSessionPaths: true, sessionWorkspace: true }) {
  const s = libSetup(profileExtra);
  const logs: string[] = [];
  const file = paths(s.nfsRoot, s.p.logRoot).libraryFile;
  mkdirSync(path.dirname(file), { recursive: true });
  const registry = (v: string | object) => writeFileSync(file, typeof v === "string" ? v : JSON.stringify(v));
  const library = () => createLibrary({ nfsRoot: s.nfsRoot, logRoot: s.p.logRoot, roots: [s.ext], forbidden: [], log: (m) => logs.push(m) });
  return { ...s, logs, registry, library };
}

test("library: 시작부터 레지스트리를 못 읽으면 추가 경로·워크스페이스가 있는 세션은 503, 없는 세션은 시작된다", async () => {
  const { mk, specs, A, B, registry, library, writeProfile } = realLibSetup();
  registry("{ nope");
  const m = mk("s1", { extraPathRoots: [path.dirname(A)], library: library() });
  await m.start();
  const is503 = (e: any) => e.statusCode === 503 && e.message === "library registry is not readable";
  await assert.rejects(m.create({ ...plain(), extraPaths: [{ path: B }] }), is503);
  await assert.rejects(m.create({ ...plain(), workspace: B }), is503);
  assert.equal((await m.send("p1", (await m.create(plain())).id, "x")).text, "echo: x");
  writeProfile({ allowSessionPaths: true, extraPaths: [{ path: B }] }); // a profile path is refused at start too
  await assert.rejects(m.send("p1", (await m.create(plain())).id, "x"), is503);
  assert.equal(specs.length, 1);
});

test("library: 라이브러리 source와 겹치는 추가 경로는 같은 422로 거절되고 log 한 줄(경로 값 없음)", async () => {
  const { mk, A, ext, registry, library, logs, writeProfile } = realLibSetup();
  const parent = path.join(ext, "p"), inner = path.join(parent, "src");
  mkdirSync(inner, { recursive: true });
  const cases: [string, string][] = [["안", path.join(A, "sub")], ["같음", A], ["포함", parent]];
  mkdirSync(path.join(A, "sub"));
  if (process.platform !== "win32") { symlinkSync(A, path.join(ext, "toA")); cases.push(["심볼릭 링크", path.join(ext, "toA")]); }
  const is422 = (e: any) => e.statusCode === 422 && /^extra path ".*" is not an existing directory inside an allowed root$/.test(e.message);
  for (const [label, p] of cases) {
    registry([{ name: "sc", source: label === "포함" ? inner : A, description: "d" }]);
    const m = mk(`s-${label}`, { extraPathRoots: [ext], library: library(), log: (w) => logs.push(w) });
    await m.start();
    logs.length = 0;
    await assert.rejects(m.create({ ...plain(), extraPaths: [{ path: p }] }), is422, label);
    assert.deepEqual(logs, ["profile p1: an extra path overlaps a library source"], label);
    // an admin-written profile path that contains the source is refused at start with the same line
    writeProfile({ allowSessionPaths: true, extraPaths: [{ path: p }] });
    logs.length = 0;
    await assert.rejects(m.send("p1", (await m.create(plain())).id, "x"), is422, label);
    assert.deepEqual(logs, ["profile p1: an extra path overlaps a library source"], label);
    writeProfile({ allowSessionPaths: true, sessionWorkspace: true });
  }
});

// code_pr: the fake also answers prDir/resolvePr.
function prSetup(profileExtra: object = { codeRepos: ["r1"], codePullRequests: true }) {
  const s = codeSetup(profileExtra);
  const prCalls: any[] = [];
  const fake = { ...s.fake, prDir: (n: string) => path.join(path.dirname(s.fake.atDir(n)), "pr"), resolvePr: async (req: any) => { prCalls.push(req); return { path: "/x", commit: "c", text: "PR-TEXT", created: true }; } };
  return { ...s, fake, prCalls };
}

test("code_pr: codePullRequests가 켜진 프로파일만 pr 폴더·handlePr·지시를 받고, 꺼지면 지금과 같다", async () => {
  for (const on of [true, false]) {
    const { mk, specs, fake } = prSetup({ codeRepos: ["r1"], codePullRequests: on });
    const m = mk("s1", { codeRepos: fake as any });
    await m.start();
    await m.send("p1", (await m.create(plain())).id, "x");
    const sp = specs[0]!;
    const sys = readFileSync(path.join(sp.agentDir, "APPEND_SYSTEM.md"), "utf8");
    assert.equal(sp.allowedRoots.includes(fake.prDir("r1")), on);
    assert.equal(typeof sp.codeAt!.handlePr, on ? "function" : "undefined");
    assert.equal(sys.includes("code_pr"), on);
    assert.equal(existsSync(fake.prDir("r1")), on);
    assert.ok(sp.allowedRoots.includes(fake.atDir("r1")));
  }
});

test("code_pr: handlePr는 허용 이름과 mayCreate를 넘기고 인자 모양을 먼저 확인하며 한도 20을 code_at과 나눠 쓴다", async () => {
  const { mk, specs, fake, calls, prCalls } = prSetup();
  const m = mk("s1", { codeRepos: fake as any });
  await m.start();
  await m.send("p1", (await m.create(plain())).id, "x");
  const { handle, handlePr } = specs[0]!.codeAt!, sig = new AbortController().signal;
  assert.equal(await handlePr!({ repo: "r1", number: 7, base: "main", head: "a".repeat(40) }, sig), "PR-TEXT");
  assert.deepEqual([prCalls[0].allowed, prCalls[0].mayCreate, prCalls[0].repo, prCalls[0].number, prCalls[0].base], [["r1"], true, "r1", 7, "main"]);
  await assert.rejects(handlePr!({ repo: 5, number: 7 }, sig), /^Error: unknown repository$/);
  await assert.rejects(handlePr!({ repo: "r1", number: "7" }, sig), /^Error: bad pull request number$/);
  await assert.rejects(handlePr!({ repo: "r1", number: 7, base: 1 }, sig), /^Error: bad base branch$/);
  await assert.rejects(handlePr!({ repo: "r1", number: 7, head: 1 }, sig), /^Error: pull request head changed$/);
  assert.equal(prCalls.length, 1);
  for (let i = 0; i < 9; i++) await handle({ repo: "r1" }, sig); // 1 (pr) + 9 + 9 = 19 reserved
  for (let i = 0; i < 9; i++) await handlePr!({ repo: "r1", number: 7 }, sig);
  await handlePr!({ repo: "r1", number: 7 }, sig); // the 20th
  await handlePr!({ repo: "r1", number: 7 }, sig);
  assert.deepEqual([prCalls.at(-2).mayCreate, prCalls.at(-1).mayCreate], [true, false]);
  await handle({ repo: "r1" }, sig);
  assert.equal(calls.at(-1).mayCreate, false);
});

test("code_pr: pr 폴더를 못 만들면 그 저장소의 PR만 빠지고 code_at은 그대로", async () => {
  const { mk, specs, fake, logs, A } = prSetup();
  const blocker = path.join(A, "file");
  writeFileSync(blocker, "x");
  const bad = { ...fake, prDir: () => path.join(blocker, "r1", "pr") };
  const m = mk("s1", { codeRepos: bad as any, log: (w) => logs.push(w) });
  await m.start();
  await m.send("p1", (await m.create(plain())).id, "x");
  const sp = specs[0]!;
  assert.ok(sp.allowedRoots.includes(fake.atDir("r1")));
  assert.equal(sp.codeAt!.handlePr, undefined);
  assert.ok(!readFileSync(path.join(sp.agentDir, "APPEND_SYSTEM.md"), "utf8").includes("code_pr"));
  assert.ok(logs.some((l) => l.includes("r1") && l.includes("skipped")), String(logs));
});
