import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { paths } from "../../src/shared/paths.ts";
import { createTestRunner, filesRead, grade, KEEP_TEST_RUNS, sumOf, testable, type RunHead, type TestRunnerDeps } from "../../src/gateway/test-runs.ts";
import { mkEnv, sleep } from "./env.ts";

const U = "/v1/admin/profile-tests";
const rules = (o: object = {}) => ({ must: [] as string[][], mustNot: [] as string[], files: [] as string[], ...o });
type Env = Awaited<ReturnType<typeof mkEnv>>;
const waitFor = async (cond: () => Promise<boolean> | boolean, ms = 8000) => { for (const end = Date.now() + ms; !(await cond()); await sleep(20)) if (Date.now() > end) throw new Error("waitFor timed out"); };

async function setup(items: object[], testRuns: Partial<TestRunnerDeps> = {}) {
  const e = await mkEnv({ maxActive: [5], gw: { _testRuns: { pollMs: 50, ...testRuns } } });
  await e.users.put("root", { admin: true });
  const id = (await e.call("POST", U, e.k.admin, { name: "묶음" })).json.id as string;
  for (const i of items) assert.equal((await e.call("POST", `${U}/${id}/items`, e.k.admin, { ...rules(), ...i })).status, 201);
  const go = (b: object) => e.call("POST", `${U}/${id}/runs`, e.k.admin, { repeats: 1, profiles: ["p1"], ...b });
  const read = async (run: string) => (await e.call("GET", `${U}/${id}/runs/${run}`, e.k.admin)).json;
  const ended = async (run: string) => { await waitFor(async () => (await read(run)).state !== "running"); return read(run); };
  return { e, id, go, read, ended };
}
const profile = (e: Env, name: string, o: object) => writeFileSync(path.join(e.p.profileDir(name), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1", model: "internal/fake", ...o }));

test("grade: 세 규칙, 대소문자와 띄어쓰기는 보지 않고 규칙이 없으면 null", () => {
  assert.equal(grade(rules(), "x", []), null);
  const r = rules({ must: [["진공 압력 저하", "vacuum low"], ["AL-1"]], mustNot: ["모르겠"], files: ["wiki/Overview.md"] });
  assert.deepEqual(grade(r, "진공압력\n저하, al-1", ["C:\\lib\\WIKI\\overview.md"]), []);
  assert.deepEqual(grade(r, "VACUUM  LOW 잘 모르겠습니다", ["wiki/log.md"]), [{ rule: "must", text: "AL-1" }, { rule: "mustNot", text: "모르겠" }, { rule: "files", text: "wiki/Overview.md" }]);
});

test("filesRead: 성공한 read만, 호출 id로 짝을 맞춘다", () => {
  const call = (id: string, name: string, p: string) => ({ type: "toolCall", id, name, arguments: { path: p } });
  assert.deepEqual(filesRead([
    { role: "user", content: "q" }, { role: "assistant", content: [{ type: "text", text: "보자" }, call("1", "read", "a.md"), call("2", "read", "no.md"), call("3", "grep", "g.md")] },
    { role: "toolResult", toolCallId: "2", toolName: "read", isError: true }, { role: "toolResult", toolCallId: "1", toolName: "read", isError: false }, { role: "toolResult", toolCallId: "3", toolName: "grep" },
    { role: "assistant", content: [call("4", "read", "a.md"), call("5", "read", "cut.md")] }, { role: "toolResult", toolCallId: "4", toolName: "read" }, { role: "assistant", content: "답" },
  ]), ["a.md"]);
});

test("시험 실행: 프로파일 둘, 채점, 저장된 사본, 세션 정리, 감사 줄", async () => {
  const { e, id, go, ended } = await setup([
    { question: "__read__/lib/wiki/overview.md", must: [["echo"]], files: ["wiki/overview.md"] },
    { question: "__read__/lib/missing.md", files: ["missing.md"] }, { question: "규칙 없음" }, { question: "__modelerror__", must: [["x"]] },
  ]);
  profile(e, "p2", { model: "internal/other" });
  writeFileSync(path.join(e.p.profileDir("p2"), "agent", "SYSTEM.md"), "짧게 답한다");
  const made = await go({ profiles: ["p1", "p2"], repeats: 2 });
  assert.deepEqual([made.status, made.json.planned, made.json.items, made.json.state], [202, 16, 4, "running"]);
  const r = await ended(made.json.id);
  assert.deepEqual([r.state, r.reason, r.by, r.answers.length], ["done", undefined, "root", 16]);
  assert.deepEqual(r.sums, Array(2).fill({ ok: 2, wrong: 2, unmarked: 2, failed: 2 }));
  assert.deepEqual(r.profiles.map((p: any) => [p.name, p.model, !!p.system]), [["p1", "internal/fake", false], ["p2", "internal/other", true]]);
  const of = (n: number) => r.answers.filter((a: any) => a.item === r.items[n].id);
  assert.ok(of(0).every((a: any) => a.ok === true && a.files[0] === "/lib/wiki/overview.md" && a.text.startsWith("echo: ")));
  assert.deepEqual(of(1)[0].miss, [{ rule: "files", text: "missing.md" }]);
  assert.ok(of(2).every((a: any) => !("ok" in a)));
  assert.ok(of(3).every((a: any) => a.error && !("ok" in a)));
  // Only the first three failed answers' sessions are left: each holds a slot of the agent server for a while.
  assert.equal(of(3).filter((a: any) => a.session).length, 3);
  const left = ["p1", "p2"].flatMap((p) => { try { return readdirSync(path.dirname(e.p.sessionDir(p, "x"))); } catch { return []; } }).filter((x) => /^[0-9a-f-]{36}$/.test(x));
  assert.deepEqual(left.sort(), of(3).flatMap((a: any) => a.session ?? []).sort());

  const list = (await e.call("GET", `${U}/${id}/runs`, e.k.admin)).json.runs;
  assert.deepEqual([list.length, list[0].items, list[0].done, "answers" in list[0]], [1, 4, 16, false]);
  const line = (await e.auditLines()).find((l) => l.event === "test_run")!;
  assert.deepEqual([line.subject, line.target, line.status], ["root", id, 200]);
  // Items changed later do not change the result; the deleted set takes its runs along.
  assert.equal((await e.call("DELETE", `${U}/${id}`, e.k.admin)).status, 204);
  assert.ok(!existsSync(path.join(e.p.profileTestsDir, `${id}.runs`)));
});

test("시험 실행: 시작을 거절하는 경우", async () => {
  const { e, id, go } = await setup([{ question: "q" }]);
  const post = (key: string) => e.call("POST", `${U}/${id}/runs`, key, { profiles: ["p1"], repeats: 1 });
  assert.equal((await post(e.k.alice)).status, 403);
  for (const b of [{ repeats: 6 }, { repeats: 0 }, { profiles: [] }, { profiles: ["p1", "p1"] }, { profiles: ["p1", "p2", "p3"] }, { x: 1 }]) assert.deepEqual([b, (await go(b)).status], [b, 400]);
  assert.equal((await e.call("GET", `${U}/${id}/runs/nope`, e.k.admin)).status, 404);
  const empty = (await e.call("POST", U, e.k.admin, { name: "빈" })).json.id;
  assert.deepEqual((await e.call("POST", `${U}/${empty}/runs`, e.k.admin, { profiles: ["p1"], repeats: 1 })).json, { error: "test set has no items" });
  profile(e, "p2", { mcpTools: ["mcp__cim__*"] });
  assert.match((await go({ profiles: ["p2"] })).json.error, /confirm with mcpOk: p2/);
  assert.deepEqual((await e.call("GET", `${U}/profiles`, e.k.admin)).json, [{ name: "p1" }, { name: "p2", mcp: true }]);
  await e.users.put("root", { admin: false });
  assert.deepEqual((await go({})).json, { error: "test runs need an admin with a user account" });
});

test("testable: 바꿀 수 있는 프로파일은 이유와 함께 거절한다", async () => {
  const e = await mkEnv(), dir = path.join(e.p.profileDir("p1"), "agent");
  const why = async (o: object) => { profile(e, "p1", o); return testable(paths(e.nfsRoot, e.logRoot), "p1").then(() => "ok", (x) => x.message.replace('profile "p1" cannot be tested: ', "")); };
  assert.equal(await why({}), "ok");
  assert.match(await why({ tools: ["read", "bash"], allowShellWithoutContainer: true }), /^it has tools other than .*\(bash\)/);
  assert.equal(await why({ scripts: ["s"] }), "it has script bundles");
  assert.equal(await why({ codePullRequests: true }), "it can make pull requests");
  assert.equal(await why({ extensions: ["x"] }), "it has extensions");
  assert.match(await why({ free: true, tools: ["read"] }), /free profile/);
  writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ packages: ["npm:x"] }));
  assert.equal(await why({}), "it has extensions in its own folder");
  writeFileSync(path.join(dir, "settings.json"), "{}");
  mkdirSync(path.join(dir, "extensions")); assert.equal(await why({}), "ok");
  writeFileSync(path.join(dir, "extensions", "a.ts"), ""); assert.equal(await why({}), "it has extensions in its own folder");
  assert.equal(await why({ runtimeVersion: "1.8.0", piExtensions: false }), "ok"); // not loaded
});

test("시험 실행: 멈추기, 하나씩만, 도는 묶음은 지우지 못한다", async () => {
  const { e, id, go, read, ended } = await setup([{ question: "__hang__" }, { question: "q" }]);
  const run = (await go({ repeats: 5 })).json.id, url = `${U}/${id}/runs/${run}`;
  await waitFor(async () => (await read(run)).state === "running");
  assert.deepEqual([(await go({})).status, (await e.call("DELETE", `${U}/${id}`, e.k.admin)).status], [409, 409]);
  await sleep(300);
  assert.equal((await e.call("POST", `${url}/stop`, e.k.admin)).status, 202);
  const r = await ended(run);
  assert.deepEqual([r.state, r.reason, r.answers.length < 10], ["stopped", undefined, true]);
  assert.ok(r.answers.every((a: any) => !a.error)); // the cut answers are not counted
  assert.equal((await e.call("POST", `${url}/stop`, e.k.admin)).status, 409);
  let again: any;
  await waitFor(async () => (again = await go({})).status === 202); // the lease went back
  await e.gw.close(); // a gateway going down cuts the hanging answer itself and leaves the run marked
  assert.equal(JSON.parse(readFileSync(path.join(e.p.profileTestsDir, `${id}.runs`, `${again.json.id}.json`), "utf8")).state, "interrupted");
});

test("사람 채점: 문항의 답을 한꺼번에, 합계와 목록에 들어가고 다시 채점할 수 있다", async () => {
  const { e, id, go, ended } = await setup([{ question: "사람이 볼 질문" }, { question: "규칙", must: [["규칙"]] }, { question: "__modelerror__" }]);
  const run = (await go({ profiles: ["p1", "p2"], repeats: 2 })).json.id, r = await ended(run), [person, ruled, failed] = r.items.map((i: any) => i.id);
  assert.deepEqual([r.sums[0], r.marks], [{ ok: 2, wrong: 0, unmarked: 2, failed: 2 }, {}]);
  const put = (b: object, key = e.k.admin, at = run) => e.call("PUT", `${U}/${id}/runs/${at}/marks`, key, b);
  const all = [[0, 0, true], [0, 1, true], [1, 0, false], [1, 1, true]].map(([profile, n, ok]) => ({ profile, n, ok }));
  assert.equal((await put({ item: person, marks: all }, e.k.alice)).status, 403);
  assert.equal((await put({ item: person, marks: [] })).status, 400);
  assert.deepEqual((await put({ item: person, marks: all }, e.k.admin, "00000000-0000-0000-0000-000000000009")).json, { error: "test run not found" });
  assert.deepEqual((await put({ item: "x", marks: all })).json, { error: "test item not found" });
  assert.deepEqual((await put({ item: ruled, marks: all })).json, { error: "test item is marked by its rules" });
  for (const marks of [all.slice(1), [...all.slice(1), all[1]], [...all, { profile: 0, n: 2, ok: true }]]) assert.deepEqual([(await put({ item: person, marks })).status], [422]);
  assert.equal((await put({ item: failed, marks: all })).status, 422); // nothing was answered

  const m = await put({ item: person, marks: all });
  assert.equal(m.status, 200, m.text);
  assert.deepEqual(m.json.answers.filter((a: any) => a.item === person).map((a: any) => [a.profile, a.n, a.ok]).sort(), all.map((x) => [x.profile, x.n, x.ok]).sort());
  assert.deepEqual([Object.keys(m.json.marks), m.json.marks[person].by, "ok" in m.json.marks[person]], [[person], "root", false]);
  assert.deepEqual(m.json.sums, [{ ok: 4, wrong: 0, unmarked: 0, failed: 2 }, { ok: 3, wrong: 1, unmarked: 0, failed: 2 }]);
  const row = (await e.call("GET", `${U}/${id}/runs`, e.k.admin)).json.runs[0];
  assert.deepEqual([row.sums, row.done, "marks" in row], [m.json.sums, 12, false]);
  assert.equal((await put({ item: person, marks: all.map((x) => ({ ...x, ok: false })) })).json.sums[0].wrong, 2);
  assert.ok((await e.auditLines()).some((l) => l.event === "admin" && l.method === "PUT" && l.target === id && l.route.endsWith("/marks")));
  assert.deepEqual(readdirSync(path.join(e.p.profileTestsDir, `${id}.runs`)).sort(), [`${run}.json`, `${run}.jsonl`]); // no lock or temporary file left
});

test("사람 채점: 도는 동안은 못 한다", async () => {
  const { e, id, go, read } = await setup([{ question: "__hang__" }]);
  const run = (await go({})).json.id, item = (await read(run)).items[0].id;
  assert.deepEqual((await e.call("PUT", `${U}/${id}/runs/${run}/marks`, e.k.admin, { item, marks: [{ profile: 0, n: 0, ok: true }] })).json, { error: "test run is running" });
  await e.gw.close();
});

// The parts a real gateway cannot show quickly: a stubbed ops and one folder shared by two runners.
function stub(e: Env, o: { send?: (n: number) => Promise<any>; leaseMs?: number } = {}) {
  let n = 0, live = 0;
  const seen = { max: 0, order: [] as string[], aborted: 0 };
  const ops: any = {
    createSession: async (_c: any, a: any) => { seen.order.push(a.profile); return { status: 201, body: { id: `s${++n}` } }; },
    sendMessage: async () => { live++; seen.max = Math.max(seen.max, live); try { return await (o.send?.(n) ?? sleep(10).then(() => ({ status: 200, body: { text: "답" } }))); } finally { live--; } },
    history: async () => ({ status: 200, body: { messages: [] } }), abort: async () => { seen.aborted++; return { status: 202 }; }, remove: async () => ({ status: 204 }),
  };
  mkdirSync(e.p.profileTestsDir, { recursive: true });
  const mk = () => createTestRunner({ dir: e.p.profileTestsDir, p: e.p, ops, users: { resolve: async (s) => ({ subject: s, profiles: [], admin: true }) }, instance: "t", log: () => {}, audit: () => {}, pollMs: 30, ...(o.leaseMs ? { leaseMs: o.leaseMs } : {}) });
  return { seen, mk };
}
const item = (id: string, o: object = {}) => ({ id, question: id, ...rules(o) });
const theSet = (items = [item("a"), item("b"), item("c")]) => ({ id: "00000000-0000-0000-0000-000000000001", name: "s", items, createdAt: "", updatedAt: "" });
const until = async (r: ReturnType<typeof createTestRunner>, run: string): Promise<Omit<RunHead, "marks"> & { answers: any[] }> => { await waitFor(async () => (await r.read(theSet().id, run))!.state !== "running"); return (await r.read(theSet().id, run))!; };

test("실행기: 동시에 둘, 프로파일을 번갈아, 600개 넘으면 거절, 최근 20번만", async () => {
  const e = await mkEnv(), { seen, mk } = stub(e), r = mk(), s = theSet();
  await assert.rejects(r.start(theSet(Array.from({ length: 61 }, (_, i) => item(`i${i}`))), { profiles: ["p1", "p2"], repeats: 5 }, "root"), /at most 600 answers/);
  let last = "";
  for (let i = 0; i < KEEP_TEST_RUNS + 2; i++) {
    await waitFor(async () => { try { last = (await r.start(s, { profiles: ["p1", "p2"], repeats: 1 }, "root")).id; return true; } catch (x: any) { if (x.statusCode === 409) return false; throw x; } });
    assert.equal((await until(r, last)).state, "done");
  }
  assert.equal(seen.max, 2);
  assert.deepEqual(seen.order.slice(0, 2).sort(), ["p1", "p2"]); // both profiles at the same time, not one after the other
  const runs = (await r.list(s.id)).runs;
  assert.deepEqual([runs.length, runs[0]!.id], [KEEP_TEST_RUNS, last]);
  assert.equal(readdirSync(path.join(e.p.profileTestsDir, `${s.id}.runs`)).length, KEEP_TEST_RUNS * 2);
  await r.close();
});

test("실행기: 하루 한도·잇단 실패·조건에서 벗어난 프로파일이면 멈추고, 설정이 바뀌면 적는다", async () => {
  const e = await mkEnv(), run = async (send: (n: number) => Promise<any>, items = theSet().items) => {
    const r = stub(e, { send }).mk();
    const x = await until(r, (await r.start(theSet(items), { profiles: ["p1"], repeats: 3 }, "root")).id);
    await r.close();
    return x;
  };
  const ok = { status: 200, body: { text: "답" } };
  const limit = await run(async (n) => (n < 3 ? ok : { status: 429, body: { error: "daily usage limit reached", scope: "subject" } }));
  assert.deepEqual([limit.state, limit.reason, limit.answers.length], ["stopped", "daily usage limit reached", 2]);
  const bad = await run(async () => ({ status: 502, body: { error: "model error" } }));
  assert.match(bad.reason!, /5 answers in a row failed: model error/);
  assert.deepEqual(bad.sums, sumOf(bad.answers, 1));
  const changed = await run(async (n) => { if (n === 2) profile(e, "p1", { model: "internal/new" }); await sleep(5); return ok; });
  assert.deepEqual([changed.state, changed.profiles[0]!.changed, changed.profiles[0]!.model], ["done", true, "internal/fake"]);
  const shell = await run(async (n) => { if (n === 2) profile(e, "p1", { scripts: ["s"] }); await sleep(5); return ok; });
  assert.deepEqual([shell.state, /script bundles/.test(shell.reason!)], ["stopped", true]);
});

test("실행기: 관문이 내려가면 중단됨, 죽은 관문의 실행은 다른 관문이 중단됨으로 적고, 멈추기는 다른 관문에서도 된다", async () => {
  const e = await mkEnv(), s = theSet();
  let free: (v: any) => void = () => {};
  const hang = () => new Promise<any>((r) => { const f = free; free = (v) => { f(v); r(v); }; });
  const { mk, seen } = stub(e, { send: hang }), a = mk(), b = mk();
  const one = (await a.start(s, { profiles: ["p1"], repeats: 1 }, "root")).id;
  await assert.rejects(b.start(s, { profiles: ["p1"], repeats: 1 }, "root"), /another test run is going on/);
  assert.equal((await b.read(s.id, one))!.state, "running");
  assert.equal(await b.isRunning(s.id), true);
  assert.equal(await b.stop(s.id, one), true);
  await waitFor(() => seen.aborted > 0);
  free({ status: 200, body: { text: "" } });
  assert.equal((await until(b, one)).state, "stopped");

  let two = "";
  await waitFor(async () => { try { two = (await a.start(s, { profiles: ["p1"], repeats: 1 }, "root")).id; return true; } catch { return false; } });
  await sleep(50);
  const closing = a.close();
  free({ status: 200, body: { text: "" } });
  await closing;
  assert.equal((await b.read(s.id, two))!.state, "interrupted");
  await assert.rejects(a.start(s, { profiles: ["p1"], repeats: 1 }, "root"), /gateway is stopping/);

  // A gateway that died: its head still says running, a half line ends the answers, and nobody holds the lease.
  const f = path.join(e.p.profileTestsDir, `${s.id}.runs`, two);
  writeFileSync(`${f}.json`, JSON.stringify({ ...JSON.parse(readFileSync(`${f}.json`, "utf8")), state: "running", sums: undefined }));
  writeFileSync(`${f}.jsonl`, `${JSON.stringify({ item: "a", profile: 0, n: 0, at: "", ms: 1, text: "x", ok: true })}\n{"item":"b","pro`);
  const dead = (await b.read(s.id, two))!;
  assert.deepEqual([dead.state, dead.answers.length, dead.sums], ["interrupted", 1, [{ ok: 1, wrong: 0, unmarked: 0, failed: 0 }]]);
  await b.close();
});
