import assert from "node:assert/strict";
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { readAudit } from "../../src/gateway/audit.ts";
import type { Scheduler } from "../../src/gateway/schedules.ts";
import { mkEnv } from "./env.ts";

const waitFor = async (cond: () => Promise<boolean>, ms = 5000) => { for (const end = Date.now() + ms; !(await cond()); await new Promise((r) => setTimeout(r, 20))) if (Date.now() > end) throw new Error("waitFor timed out"); };
const daily = { name: "아침 요약", enabled: true, profile: "p1", wake: { kind: "daily", at: "09:00" }, message: "어제 일을 정리해 줘" };

async function setup(gw: object = {}) {
  let clock = Date.now();
  let sch!: Scheduler;
  const e = await mkEnv({ maxActive: [5], gw: { ...gw, _scheduler: { now: () => clock, take: (s: Scheduler) => { sch = s; }, ...(gw as { _scheduler?: object })._scheduler } } });
  await e.users.put("root", { admin: true }); // the admin key's subject has a user account
  const list = async () => (await e.call("GET", "/v1/admin/schedules", e.k.admin)).json;
  return { e, list, sch: () => sch, tick: (to: number, kind: "time" | "wiki") => { clock = to; return sch.tick(kind); } };
}

test("관리 경로: 만들기·목록(기록과 함께)·고치기·지금 실행·지우기", async () => {
  const { e, list, sch } = await setup();
  const made =await e.call("POST", "/v1/admin/schedules", e.k.admin, daily);
  assert.equal(made.status, 201);
  const id = made.json.id;
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.deepEqual([made.json.owner, made.json.state], ["root", { runs: [] }]);
  assert.equal(made.json.armedAt, made.json.createdAt);
  assert.deepEqual((await list()).bridge, false);

  const run = await e.call("POST", `/v1/admin/schedules/${id}/run`, e.k.admin);
  assert.deepEqual([run.status, run.json], [202, { started: true }]);
  await waitFor(async () => !sch().running(id) && (await list()).schedules[0].state.runs.length === 1);
  const [r] = (await list()).schedules[0].state.runs;
  assert.deepEqual([r.ok, r.manual, r.error], [true, true, undefined]);
  const hist = await e.call("GET", `/v1/sessions/p1/${r.session}/messages`, e.k.admin);
  assert.equal(hist.status, 200);
  assert.match(hist.text, /echo: 어제 일을 정리해 줘/); // the answer stays in the session

  // An admin save keeps the run record; switching off and on again re-arms.
  const off = await e.call("PUT", `/v1/admin/schedules/${id}`, e.k.admin, { ...daily, enabled: false, name: "꺼 둔 요약" });
  assert.equal(off.status, 200);
  assert.deepEqual([off.json.name, off.json.armedAt, off.json.state.runs.length, off.json.owner], ["꺼 둔 요약", made.json.armedAt, 1, "root"]);
  const on = await e.call("PUT", `/v1/admin/schedules/${id}`, e.k.admin, daily);
  assert.notEqual(on.json.armedAt, made.json.armedAt);
  const lines = (await e.auditLines()).filter((l) => l.target === id);
  assert.ok(lines.some((l) => l.event === "schedule_run" && l.subject === "root" && l.id === r.session));
  assert.ok(lines.some((l) => l.event === "admin" && l.route === "/v1/admin/schedules/:id" && l.method === "PUT"));
  assert.ok(lines.every((l) => !JSON.stringify(l).includes("어제 일을"))); // never the message

  assert.equal((await e.call("DELETE", `/v1/admin/schedules/${id}`, e.k.admin)).status, 204);
  assert.deepEqual((await list()).schedules, []);
  assert.equal((await e.call("DELETE", `/v1/admin/schedules/${id}`, e.k.admin)).status, 404);
});

test("관리 경로: 검사 실패마다 그 상태와 문구", async () => {
  const { e } = await setup();
  const post = (b: object, key = e.k.admin) => e.call("POST", "/v1/admin/schedules", key, b);
  assert.equal((await post(daily, e.k.alice)).status, 403);
  assert.equal((await post({ ...daily, wake: { kind: "every", minutes: 4 } })).status, 400);
  assert.equal((await post({ ...daily, wake: { kind: "daily", at: "24:00" } })).status, 400);
  assert.equal((await post({ ...daily, name: "두\n줄" })).status, 400);
  assert.equal((await post({ ...daily, extra: 1 })).status, 400);
  const cases: [object, number, string][] = [
    [{ ...daily, profile: "../x" }, 400, "invalid profile name"],
    [{ ...daily, profile: "nope" }, 422, 'profile "nope" not found'],
    [{ ...daily, wake: { kind: "wiki", category: "docs" } }, 422, 'category "docs" not found'],
    [{ ...daily, conversation: "room-1" }, 422, "conversation needs BRIDGE_URL and BRIDGE_SEND_TOKEN on the gateway"],
  ];
  for (const [b, status, error] of cases) assert.deepEqual(await post(b).then((r) => [r.status, r.json.error]), [status, error]);
  // The admin key's subject must itself be an admin user, not merely have an account.
  for (const step of [() => e.users.remove("root"), () => e.users.put("root", { admin: false })]) {
    await step();
    assert.deepEqual(await post(daily).then((r) => [r.status, r.json.error]), [422, "schedules need an admin with a user account"]);
  }
  await e.users.put("root", { admin: true });
  for (let i = 0; i < 50; i++) assert.equal((await post({ ...daily, name: `n${i}`, enabled: false })).status, 201);
  assert.deepEqual(await post(daily).then((r) => [r.status, r.json.error]), [422, "at most 50 schedules"]);
  for (const bad of ["x.state", "00000000-0000-4000-8000-00000000000z", "nope"]) assert.equal((await e.call("PUT", `/v1/admin/schedules/${bad}`, e.k.admin, daily)).status, 404);

  const id = (await e.call("GET", "/v1/admin/schedules", e.k.admin)).json.schedules[0].id;
  for (const [method, url, b] of [["GET", "/v1/admin/schedules"], ["PUT", `/v1/admin/schedules/${id}`, daily], ["DELETE", `/v1/admin/schedules/${id}`], ["POST", `/v1/admin/schedules/${id}/run`]] as const) {
    assert.equal((await e.call(method, url, e.k.alice, b)).status, 403, `${method} ${url}`);
  }
  assert.deepEqual(await e.call("POST", `/v1/admin/schedules/${id}/run`, e.k.admin, { item: "a" }).then((r) => [r.status, r.json.error]), [400, "item is only for a wiki wake"]);
  assert.deepEqual(await e.call("POST", `/v1/admin/schedules/${id}/run`, e.k.admin, { other: 1 }).then((r) => [r.status, r.json.error]), [400, "body may only hold item"]);
});

test("BRIDGE_URL만 있으면 대화방이 있는 예약은 422", async () => {
  const { e } = await setup({ bridgeUrl: "http://127.0.0.1:9" });
  assert.deepEqual(await e.call("POST", "/v1/admin/schedules", e.k.admin, { ...daily, conversation: "room-1" }).then((r) => [r.status, r.json.error]), [422, "conversation needs BRIDGE_URL and BRIDGE_SEND_TOKEN on the gateway"]);
  assert.equal((await e.call("GET", "/v1/admin/schedules", e.k.admin)).json.bridge, false);
});

test("BRIDGE_URL과 BRIDGE_SEND_TOKEN이 있으면 대화방이 있는 예약을 받음", async () => {
  const { e } = await setup({ bridgeUrl: "http://127.0.0.1:9", bridgeSendToken: "b".repeat(32) });
  const r = await e.call("POST", "/v1/admin/schedules", e.k.admin, { ...daily, conversation: "room-1" });
  assert.deepEqual([r.status, r.json.conversation], [201, "room-1"]);
  assert.equal((await e.call("GET", "/v1/admin/schedules", e.k.admin)).json.bridge, true);
  const put = await e.call("PUT", `/v1/admin/schedules/${r.json.id}`, e.k.admin, daily);
  assert.equal(put.json.conversation, undefined); // a body without it removes it
});

test("끄는 저장은 카테고리의 위키가 꺼졌거나 프로필이 없어져도 받고, 켜는 저장은 거절하며, 모양 검사는 그대로", async () => {
  const { e } = await setup();
  mkdirSync(path.dirname(e.p.libraryFile), { recursive: true });
  const lib = (wiki: boolean) => writeFileSync(e.p.libraryFile, JSON.stringify([{ name: "docs", source: path.join(e.root, "src-docs"), description: "문서", wiki }]));
  lib(true);
  const wikiWake = { ...daily, wake: { kind: "wiki", category: "docs" } };
  const id = (await e.call("POST", "/v1/admin/schedules", e.k.admin, wikiWake)).json.id, put = (b: object) => e.call("PUT", `/v1/admin/schedules/${id}`, e.k.admin, b);
  lib(false); // the category's wiki is switched off
  assert.deepEqual(await put(wikiWake).then((r) => [r.status, r.json.error]), [422, 'category "docs" has its wiki off']);
  const off = await put({ ...wikiWake, enabled: false });
  assert.deepEqual([off.status, off.json.enabled], [200, false]);
  writeFileSync(e.p.libraryFile, "[]"); // the category is gone
  assert.equal((await put({ ...wikiWake, enabled: false, name: "다시" })).status, 200);
  assert.deepEqual(await put(wikiWake).then((r) => [r.status, r.json.error]), [422, 'category "docs" not found']);
  // the profile is gone
  assert.equal((await put({ ...daily, enabled: false, profile: "gone" })).status, 200);
  assert.deepEqual(await put({ ...daily, profile: "gone" }).then((r) => [r.status, r.json.error]), [422, 'profile "gone" not found']);
  // shapes are still checked when switching off
  assert.equal((await put({ ...daily, enabled: false, profile: "../x" })).status, 400);
  assert.equal((await put({ ...wikiWake, enabled: false, wake: { kind: "wiki", category: "../x" } })).status, 400);
});

test("위키 깨움 끝까지: 켤 때 있던 페이지는 실행하지 않고, 페이지가 새로워져 두 번 같게 보이면 그 항목으로 lot 아닌 세션을 만듦", async () => {
  const { e, list, tick, sch } = await setup();
  mkdirSync(path.dirname(e.p.libraryFile), { recursive: true });
  writeFileSync(e.p.libraryFile, JSON.stringify([{ name: "docs", source: path.join(e.root, "src-docs"), description: "문서", wiki: true }, { name: "plain", source: path.join(e.root, "src-plain"), description: "위키 없음" }]));
  assert.deepEqual(await e.call("POST", "/v1/admin/schedules", e.k.admin, { ...daily, wake: { kind: "wiki", category: "plain" } }).then((r) => [r.status, r.json.error]), [422, 'category "plain" has its wiki off']);
  const page = path.join(e.p.libraryRoot, "docs", "item-a", "wiki", "index.md");
  mkdirSync(path.dirname(page), { recursive: true });
  writeFileSync(page, "# A\n");
  const t0 = Date.now();
  utimesSync(page, new Date(t0 - 3_600_000), new Date(t0 - 3_600_000));
  const made = await e.call("POST", "/v1/admin/schedules", e.k.admin, { ...daily, wake: { kind: "wiki", category: "docs" }, message: "{category}의 {item} 위키를 요약해 줘" });
  assert.equal(made.status, 201);
  const id = made.json.id;
  const runs = async () => (await list()).schedules[0].state.runs;
  assert.deepEqual(await e.call("POST", `/v1/admin/schedules/${id}/run`, e.k.admin).then((r) => [r.status, r.json.error]), [400, "item required for a wiki wake"]);

  await tick(t0, "wiki"); // arms: item-a's page time is recorded
  await tick(t0 + 60_000, "wiki");
  await tick(t0 + 120_000, "wiki");
  assert.deepEqual(await runs(), []);
  utimesSync(page, new Date(t0), new Date(t0)); // the structurer rewrote the page
  await tick(t0 + 180_000, "wiki"); // first sight of the new time
  assert.deepEqual(await runs(), []);
  await tick(t0 + 240_000, "wiki"); // same again: the write is over
  await waitFor(async () => !sch().running(id) && (await runs()).length === 1);
  const [r] = await runs();
  assert.deepEqual([r.ok, r.item], [true, "item-a"]);
  const hist = await e.call("GET", `/v1/sessions/p1/${r.session}/messages`, e.k.admin);
  assert.match(hist.text, /echo: docs의 item-a 위키를 요약해 줘/);
  await tick(t0 + 300_000, "wiki");
  await tick(t0 + 360_000, "wiki");
  assert.equal((await runs()).length, 1); // that version ran once

  // A lot wake makes the lot's session; run-now names the item.
  const lot = await e.call("POST", "/v1/admin/schedules", e.k.admin, { ...daily, name: "lot 요약", wake: { kind: "wiki", category: "lot" } });
  assert.equal((await e.call("POST", `/v1/admin/schedules/${lot.json.id}/run`, e.k.admin, { item: "L1" })).status, 202);
  await waitFor(async () => !sch().running(lot.json.id) && (await list()).schedules.find((s: any) => s.id === lot.json.id).state.runs.length === 1);
  const sessions = await e.call("GET", "/v1/sessions?profile=p1&lot=L1", e.k.admin);
  assert.equal(sessions.json.length, 1);
  assert.equal(sessions.json[0].lot, "L1");
  await waitFor(async () => !sch().running(lot.json.id) && !sch().running(id)); // the lease is given back before the folders go
});

test("주인이 관리자에서 내려가면(UserStore) 그 예약의 실행은 세션 없이 실패로 적힘", async () => {
  const { e, list, sch } = await setup();
  const id = (await e.call("POST", "/v1/admin/schedules", e.k.admin, daily)).json.id;
  await e.users.put("root", { admin: false, chat: true, profiles: ["p1"] }); // still a chat user with the profile, no longer an admin
  assert.equal((await e.call("POST", `/v1/admin/schedules/${id}/run`, e.k.admin)).status, 202); // the key is still an admin key
  await waitFor(async () => !sch().running(id) && (await list()).schedules[0].state.runs.length === 1);
  const [r] = (await list()).schedules[0].state.runs;
  assert.deepEqual([r.ok, r.error, r.session], [false, "owner is no longer an admin", undefined]);
});

test("목록: 실행 기록 파일이 깨졌으면 그 줄만 읽지 못함으로 보여 줌", async () => {
  const { e, list } = await setup();
  const a = (await e.call("POST", "/v1/admin/schedules", e.k.admin, daily)).json.id;
  const b = (await e.call("POST", "/v1/admin/schedules", e.k.admin, { ...daily, name: "둘째" })).json.id;
  writeFileSync(path.join(e.p.schedulesDir, `${a}.state.json`), "{broken");
  const byId = Object.fromEntries((await list()).schedules.map((s: any) => [s.id, s.state]));
  assert.deepEqual(byId[a], { runs: [], unreadable: true });
  assert.deepEqual(byId[b], { runs: [] });
});

test("멈춤: preClose부터 새 실행은 없고, 요청이 빠지는 동안 끝난 실행은 결과와 감사 줄을 남김", async () => {
  let open!: () => void, reached!: () => void;
  const gate = new Promise<void>((r) => { open = r; }), inSend = new Promise<void>((r) => { reached = r; });
  const ops = {
    createSession: async () => ({ status: 200, body: { id: "s-drain" } }),
    sendMessage: async () => { reached(); await gate; return { status: 200, body: { text: "답" } }; },
    abort: async () => ({ status: 200 }),
  };
  const { e, list, sch } = await setup({ _scheduler: { ops } });
  const s = (await e.call("POST", "/v1/admin/schedules", e.k.admin, daily)).json;
  assert.equal((await e.call("POST", `/v1/admin/schedules/${s.id}/run`, e.k.admin)).status, 202);
  await inSend;
  const before = await list();
  // A request still being received keeps the gateway draining.
  const sock = net.connect(e.port, "127.0.0.1");
  await new Promise((r) => sock.once("connect", r));
  sock.write(`POST /v1/admin/schedules HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{`);
  await new Promise((r) => setTimeout(r, 50));
  const closed = e.gw.close();
  await waitFor(() => sch().runNow(s).then(() => false, (x) => x.statusCode === 503));
  open();
  await waitFor(async () => !sch().running(s.id));
  sock.destroy();
  await closed;
  const st = JSON.parse(readFileSync(path.join(e.p.schedulesDir, `${s.id}.state.json`), "utf8"));
  assert.deepEqual(st.runs.map((r: any) => [r.ok, r.session]), [[true, "s-drain"]]);
  const lines = (await readAudit(e.p.auditDir, { from: "2000-01-01", to: "2999-12-31", limit: 1000 })).entries; // read directly: no flush of our own
  assert.ok(lines.some((l) => l.event === "schedule_run" && l.target === s.id && l.status === 200));
  assert.equal(before.schedules[0].state.running !== undefined, true);
});
