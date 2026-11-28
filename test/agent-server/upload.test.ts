import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { buildAgentServer } from "../../src/agent-server/http.ts";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { SessionManager, UPLOAD_MAX } from "../../src/agent-server/session-manager.ts";
import { ATTACH_MARK } from "../../src/shared/names.ts";
import { paths } from "../../src/shared/paths.ts";

const FAKE_PI = path.resolve(import.meta.dirname, "../fixtures/fake-pi.mjs");
const TOKEN = "t";
const managers: SessionManager[] = [];
const dirs: string[] = [];
after(async () => {
  await Promise.all(managers.map((m) => m.stop().catch(() => {})));
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

async function setup() {
  const root = mkdtempSync(path.join(tmpdir(), "up-test-"));
  dirs.push(root);
  const nfsRoot = path.join(root, "nfs"), logRoot = path.join(root, "logs");
  const p = paths(nfsRoot, logRoot);
  mkdirSync(path.join(p.profileDir("p1"), "agent"), { recursive: true });
  writeFileSync(path.join(p.profileDir("p1"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake" }));
  const m = new SessionManager({ scriptRoot: "/no-scripts", nfsRoot, logRoot, serverId: "s1", addr: "s1:1", maxActive: 5, extraPathRoots: [], localRunDir: path.join(root, "local"), adapters: { pi: piAdapter }, cliPathFor: () => FAKE_PI, leaseTtlMs: 3000, renewMs: 300 });
  managers.push(m);
  await m.start();
  const s = await m.create({ profile: "p1", owner: "u1" });
  const up = path.join(p.sessionDir("p1", s.id), "uploads");
  return { m, p, s, up };
}
const code = (n: number) => (e: any) => e.statusCode === n;

test("이름 정리 뒤 uploads/에 저장, 같은 이름은 덮어씀, 임시 파일은 남지 않음", async () => {
  const { m, s, up } = await setup();
  assert.deepEqual(await m.upload("p1", s.id, "../보고서 1.txt", Buffer.from("a")), { name: "_._보고서_1.txt", bytes: 1 });
  await m.upload("p1", s.id, "../보고서 1.txt", Buffer.from("bb"));
  assert.deepEqual(readdirSync(up), ["_._보고서_1.txt"]);
  assert.equal(readFileSync(path.join(up, "_._보고서_1.txt"), "utf8"), "bb");
});

test("NUL 바이트는 415, 5 MiB 초과는 413", async () => {
  const { m, s, up } = await setup();
  await assert.rejects(m.upload("p1", s.id, "a.bin", Buffer.from([65, 0, 66])), code(415));
  await assert.rejects(m.upload("p1", s.id, "a.txt", Buffer.alloc(UPLOAD_MAX + 1, 65)), code(413));
  await m.upload("p1", s.id, "max.txt", Buffer.alloc(UPLOAD_MAX, 65));
  assert.deepEqual(readdirSync(up), ["max.txt"]);
});

test("세션당 20개·50 MiB, 덮어쓰기는 이전 크기를 세지 않음", async () => {
  const { m, s } = await setup();
  for (let i = 0; i < 20; i++) await m.upload("p1", s.id, `f${i}.txt`, Buffer.from("x"));
  await assert.rejects(m.upload("p1", s.id, "f20.txt", Buffer.from("x")), code(413));
  await m.upload("p1", s.id, "f0.txt", Buffer.from("y")); // overwrite is fine at the count limit
  const big = await setup();
  for (let i = 0; i < 9; i++) await big.m.upload("p1", big.s.id, `b${i}.txt`, Buffer.alloc(UPLOAD_MAX, 65)); // 45 MiB
  await big.m.upload("p1", big.s.id, "b0.txt", Buffer.alloc(UPLOAD_MAX, 66)); // replacing: still 45
  await big.m.upload("p1", big.s.id, "b9.txt", Buffer.alloc(UPLOAD_MAX, 65)); // exactly 50
  await assert.rejects(big.m.upload("p1", big.s.id, "c.txt", Buffer.from("x")), code(413));
});

test("동시 업로드도 개수 한도를 넘지 않음", async () => {
  const { m, s, up } = await setup();
  const r = await Promise.allSettled(Array.from({ length: 25 }, (_, i) => m.upload("p1", s.id, `c${i}.txt`, Buffer.from("x"))));
  assert.equal(r.filter((x) => x.status === "fulfilled").length, 20);
  assert.equal(readdirSync(up).length, 20);
});

test("uploads가 심볼릭 링크(junction)면 409이고 대상에 쓰지 않음", async () => {
  const { m, p, s, up } = await setup();
  const target = path.join(path.dirname(p.sessionsBase), "elsewhere");
  mkdirSync(target);
  symlinkSync(target, up, "junction");
  await assert.rejects(m.upload("p1", s.id, "a.txt", Buffer.from("x")), code(409));
  assert.deepEqual(readdirSync(target), []);
});

test("세션 삭제 시 uploads도 함께 삭제", async () => {
  const { m, p, s } = await setup();
  await m.upload("p1", s.id, "a.txt", Buffer.from("x"));
  await m.remove("p1", s.id);
  assert.equal(existsSync(p.sessionDir("p1", s.id)), false);
});

test("자동 이름은 첨부 경로를 포함하지 않음", async () => {
  const { m, s } = await setup();
  await m.send("p1", s.id, `요약해 줘${ATTACH_MARK}/nfs/agent/sessions/p1/x/uploads/a.txt`);
  assert.equal((await m.get("p1", s.id)).name, "요약해 줘");
});

test("HTTP: base64 본문을 풀어 저장, base64가 아니면 400, 6 MiB 넘는 본문도 받음", async () => {
  const { m, s, up } = await setup();
  const app = buildAgentServer(m, TOKEN);
  const post = (payload: object) => app.inject({ method: "POST", url: `/internal/sessions/p1/${s.id}/files`, headers: { "x-internal-token": TOKEN, "x-caller-subject": "u1" }, payload });
  const r = await post({ name: "a.txt", content: Buffer.from("hello").toString("base64") });
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(r.json(), { name: "a.txt", bytes: 5 });
  assert.equal(readFileSync(path.join(up, "a.txt"), "utf8"), "hello");
  assert.equal((await post({ name: "b.txt", content: "not base64!" })).statusCode, 400);
  const big = await post({ name: "big.txt", content: Buffer.alloc(UPLOAD_MAX, 65).toString("base64") });
  assert.equal(big.statusCode, 200, big.body);
  const nul = await post({ name: "n.txt", content: Buffer.from([0]).toString("base64") });
  assert.equal(nul.statusCode, 415);
  assert.equal(nul.json().error, "text files only");
  await app.close();
});

// Fake container runtime (as container-session.test.ts): records the run arguments.
test("container 세션: uploads를 읽기 전용으로 mount하고 허용 경로에 넣음, 링크면 넣지 않음", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "up-ct-"));
  dirs.push(root);
  const state = path.join(root, "rt-state");
  const nfsRoot = path.join(root, "nfs"), logRoot = path.join(root, "logs");
  const p = paths(nfsRoot, logRoot);
  mkdirSync(path.join(p.profileDir("p1"), "agent"), { recursive: true });
  writeFileSync(path.join(p.profileDir("p1"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake", isolation: "container", tools: ["read"] }));
  const roots: string[][] = [];
  const container = { runtime: [process.execPath, path.resolve(import.meta.dirname, "../fixtures/fake-runtime.mjs"), state], image: "test-image", network: "n", user: "1000:1000", memory: "1g", pids: 256, extraArgs: [], serverTag: "abcd1234" };
  const m = new SessionManager({ scriptRoot: "/no-scripts", nfsRoot, logRoot, serverId: "s1", addr: "s1:1", maxActive: 5, extraPathRoots: [], localRunDir: path.join(root, "local"), cliPathFor: () => FAKE_PI, leaseTtlMs: 3000, renewMs: 300, container,
    adapters: { pi: { ...piAdapter, start: async (s) => { roots.push(s.allowedRoots); return piAdapter.start(s); } } } });
  managers.push(m);
  await m.start();
  const runs = () => readFileSync(path.join(state, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]).filter((c) => c[0] === "run");
  const vols = (c: string[]) => c.filter((_, i) => c[i - 1] === "-v");
  const s = await m.create({ profile: "p1", owner: "u1" });
  const up = path.join(p.sessionDir("p1", s.id), "uploads");
  await m.send("p1", s.id, "x"); // no upload yet: the folder is made so a later upload shows up in the running container
  assert.ok(vols(runs()[0]!).includes(`${up}:${up}:ro`), vols(runs()[0]!).join("\n"));
  assert.ok(roots[0]!.includes(up));
  const s2 = await m.create({ profile: "p1", owner: "u1" });
  const up2 = path.join(p.sessionDir("p1", s2.id), "uploads");
  mkdirSync(path.join(root, "other"));
  symlinkSync(path.join(root, "other"), up2, "junction");
  await m.send("p1", s2.id, "x");
  assert.ok(!vols(runs()[1]!).some((v) => v.startsWith(up2)));
  assert.ok(!roots[1]!.includes(up2));
});
