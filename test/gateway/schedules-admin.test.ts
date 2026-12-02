import assert from "node:assert/strict";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Scheduler } from "../../src/gateway/schedules.ts";
import { mkEnv } from "./env.ts";

const waitFor = async (cond: () => Promise<boolean>, ms = 5000) => { for (const end = Date.now() + ms; !(await cond()); await new Promise((r) => setTimeout(r, 20))) if (Date.now() > end) throw new Error("waitFor timed out"); };
const daily = { name: "아침 요약", enabled: true, profile: "p1", wake: { kind: "daily", at: "09:00" }, message: "어제 일을 정리해 줘" };

async function setup(gw: object = {}) {
  let clock = Date.now();
  let sch!: Scheduler;
  const e = await mkEnv({ maxActive: [5], gw: { _scheduler: { now: () => clock, take: (s: Scheduler) => { sch = s; } }, ...gw } });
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
  await waitFor(async () => (await list()).schedules[0].state.runs.length === 1 && !sch().running(id));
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
    [{ ...daily, conversation: "room-1" }, 422, "conversation needs BRIDGE_URL on the gateway"],
  ];
  for (const [b, status, error] of cases) assert.deepEqual(await post(b).then((r) => [r.status, r.json.error]), [status, error]);
  await e.users.remove("root");
  assert.deepEqual(await post(daily).then((r) => [r.status, r.json.error]), [422, "schedules need an admin with a user account"]);
  await e.users.put("root", { admin: true });
  for (let i = 0; i < 50; i++) assert.equal((await post({ ...daily, name: `n${i}`, enabled: false })).status, 201);
  assert.deepEqual(await post(daily).then((r) => [r.status, r.json.error]), [422, "at most 50 schedules"]);
  for (const bad of ["x.state", "00000000-0000-4000-8000-00000000000z", "nope"]) assert.equal((await e.call("PUT", `/v1/admin/schedules/${bad}`, e.k.admin, daily)).status, 404);

  const id = (await e.call("GET", "/v1/admin/schedules", e.k.admin)).json.schedules[0].id;
  assert.deepEqual(await e.call("POST", `/v1/admin/schedules/${id}/run`, e.k.admin, { item: "a" }).then((r) => [r.status, r.json.error]), [400, "item is only for a wiki wake"]);
  assert.deepEqual(await e.call("POST", `/v1/admin/schedules/${id}/run`, e.k.admin, { other: 1 }).then((r) => [r.status, r.json.error]), [400, "body may only hold item"]);
});

test("BRIDGE_URL이 있으면 대화방이 있는 예약을 받음", async () => {
  const { e } = await setup({ bridgeUrl: "http://127.0.0.1:9" });
  const r = await e.call("POST", "/v1/admin/schedules", e.k.admin, { ...daily, conversation: "room-1" });
  assert.deepEqual([r.status, r.json.conversation], [201, "room-1"]);
  assert.equal((await e.call("GET", "/v1/admin/schedules", e.k.admin)).json.bridge, true);
  const put = await e.call("PUT", `/v1/admin/schedules/${r.json.id}`, e.k.admin, daily);
  assert.equal(put.json.conversation, undefined); // a body without it removes it
});

test("위키 깨움 끝까지: 켤 때 있던 페이지는 실행하지 않고, 페이지가 새로워져 두 번 같게 보이면 그 항목으로 lot 아닌 세션을 만듦", async () => {
  const { e, list, tick, sch } = await setup();
  mkdirSync(path.dirname(e.p.libraryFile), { recursive: true });
  writeFileSync(e.p.libraryFile, JSON.stringify([{ name: "docs", source: path.join(e.root, "src-docs"), description: "문서", wiki: true }]));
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
  await waitFor(async () => (await runs()).length === 1 && !(await list()).schedules[0].state.running);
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
  await waitFor(async () => (await list()).schedules.find((s: any) => s.id === lot.json.id).state.runs.length === 1);
  const sessions = await e.call("GET", "/v1/sessions?profile=p1&lot=L1", e.k.admin);
  assert.equal(sessions.json.length, 1);
  assert.equal(sessions.json[0].lot, "L1");
  await waitFor(async () => !sch().running(lot.json.id) && !sch().running(id)); // the lease is given back before the folders go
});
