import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { addProfile, announce, fakeAgent, mkEnv } from "./env.ts";

type Env = Awaited<ReturnType<typeof mkEnv>>;
const make = (e: Env, key: string, body: object) => e.call("POST", "/v1/session-groups", key, body);
const groups = async (e: Env, key: string, profile = "p1") => (await e.call("GET", `/v1/session-groups?profile=${profile}`, key)).json.groups;

test("세션 묶음 만들기·고치기·지우기: 이름은 앞뒤 공백을 떼고, 같은 이름 409, 없는 id 404, workspace를 빼고 고치면 지워짐", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const r = await make(e, e.k.alice, { profile: "p1", name: "  분석  ", workspace: "/data/work/a" });
  assert.equal(r.status, 201);
  const g = r.json;
  assert.match(g.id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(g, { id: g.id, name: "분석", workspace: "/data/work/a" });
  assert.deepEqual(await groups(e, e.k.alice), [g]);
  assert.equal((await make(e, e.k.alice, { profile: "p1", name: "분석" })).status, 409);
  const b = (await make(e, e.k.alice, { profile: "p1", name: "기타" })).json;
  assert.equal((await e.call("PUT", `/v1/session-groups/p1/${b.id}`, e.k.alice, { name: "분석" })).status, 409);
  const put = await e.call("PUT", `/v1/session-groups/p1/${g.id}`, e.k.alice, { name: "분석" }); // same name as itself: fine
  assert.deepEqual([put.status, put.json], [200, { id: g.id, name: "분석" }]);
  assert.equal((await e.call("PUT", "/v1/session-groups/p1/nope", e.k.alice, { name: "x" })).status, 404);
  assert.equal((await e.call("DELETE", "/v1/session-groups/p1/nope", e.k.alice)).status, 404);
  assert.equal((await e.call("DELETE", `/v1/session-groups/p1/${b.id}`, e.k.alice)).status, 204);
  assert.deepEqual(await groups(e, e.k.alice), [{ id: g.id, name: "분석" }]);
  for (const bad of [{ profile: "p1" }, { profile: "p1", name: "" }, { profile: "p1", name: "   " }, { profile: "p1", name: "x".repeat(61) }, { profile: "p1", name: "a\tb" },
    { profile: "p1", name: "a", workspace: "" }, { profile: "p1", name: "a", workspace: 1 }, { profile: "p1", name: "a", workspace: "a".repeat(1025) }, { profile: "p1", name: "a", x: 1 }]) {
    assert.equal((await make(e, e.k.alice, bad)).status, 400, JSON.stringify(bad).slice(0, 60));
  }
  assert.equal((await make(e, e.k.alice, { profile: "p1", name: "x".repeat(60) })).status, 201);
});

test("세션 묶음: 사용자·프로파일마다 따로, 남의 묶음은 보이지도 고쳐지지도 않음, 권한 없는 프로파일 403, 파일 이름은 subject가 아닌 해시", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const g = (await make(e, e.k.alice, { profile: "p1", name: "내 것" })).json;
  assert.deepEqual(await groups(e, e.k.bob), []);
  assert.deepEqual(await groups(e, e.k.admin), []); // an admin has no view of others' groups
  assert.deepEqual(await groups(e, e.k.admin, "p2"), []);
  assert.equal((await e.call("PUT", `/v1/session-groups/p1/${g.id}`, e.k.bob, { name: "뺏기" })).status, 404);
  assert.equal((await e.call("DELETE", `/v1/session-groups/p1/${g.id}`, e.k.admin)).status, 404);
  assert.equal((await make(e, e.k.bob, { profile: "p1", name: "내 것" })).status, 201, "names are per user");
  assert.equal((await make(e, e.k.alice, { profile: "p2", name: "x" })).status, 403);
  assert.equal((await e.call("GET", "/v1/session-groups?profile=p2", e.k.alice)).status, 403);
  assert.equal((await e.call("GET", "/v1/session-groups?profile=..", e.k.alice)).status, 400);
  const files = readdirSync(path.join(e.p.sessionGroupsDir, "p1"));
  assert.ok(files.every((f) => /^[0-9a-f]{64}\.json$/.test(f)), files.join());
  assert.ok(files.some((f) => JSON.parse(readFileSync(path.join(e.p.sessionGroupsDir, "p1", f), "utf8")).owner === "alice"));
});

test("세션 묶음은 한 사용자·프로파일에 50개까지(51번째 422)", async () => {
  const e = await mkEnv({ maxActive: [5] });
  for (let i = 0; i < 50; i++) assert.equal((await make(e, e.k.alice, { profile: "p1", name: `g${i}` })).status, 201); // one at a time: parallel posts wait on the lock
  const r = await make(e, e.k.alice, { profile: "p1", name: "g50" });
  assert.deepEqual([r.status, r.json.error], [422, "at most 50 session groups per profile"]);
  assert.equal((await make(e, e.k.bob, { profile: "p1", name: "g50" })).status, 201);
});

test("묶음에서 세션 만들기: 묶음의 workspace를 채우고 요청의 workspace가 이기며, 없는 묶음·남의 묶음은 404", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const f = await fakeAgent("extra");
  announce(e, f.addr);
  const g = (await make(e, e.k.alice, { profile: "p1", name: "a", workspace: "/data/work/a" })).json;
  const plain = (await make(e, e.k.alice, { profile: "p1", name: "b" })).json;
  assert.equal((await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1", group: g.id })).status, 200);
  assert.equal((await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1", group: g.id, workspace: "/data/work/z" })).status, 200);
  assert.equal((await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1", group: plain.id })).status, 200);
  assert.deepEqual(f.hits.bodies, [{ workspace: "/data/work/a", group: g.id }, { workspace: "/data/work/z", group: g.id }, { group: plain.id }]);
  const n = f.hits.n;
  for (const [key, group] of [[e.k.alice, "nope"], [e.k.bob, g.id]] as const) {
    const r = await e.call("POST", "/v1/sessions", key, { profile: "p1", group });
    assert.deepEqual([r.status, r.json.error], [404, "session group not found"]);
  }
  assert.equal(f.hits.n, n, "an unknown group never reaches the agent server");
});

test("workspace가 있는 묶음에 lot을 주면 에이전트 서버의 400, 세션 meta와 목록에 group이 남음", async () => {
  const e = await mkEnv({ maxActive: [5] });
  addProfile(e, "p3", { sessionWorkspace: true });
  const g = (await make(e, e.k.admin, { profile: "p3", name: "ws", workspace: "/data/work/a" })).json;
  const r = await e.call("POST", "/v1/sessions", e.k.admin, { profile: "p3", group: g.id, lot: "L1" });
  assert.deepEqual([r.status, r.json.error], [400, "a workspace session cannot have a lot"]);
  const plain = (await make(e, e.k.admin, { profile: "p3", name: "plain" })).json;
  const s = await e.call("POST", "/v1/sessions", e.k.admin, { profile: "p3", group: plain.id, lot: "L1" });
  assert.deepEqual([s.status, s.json.group, s.json.lot], [200, plain.id, "L1"]);
  assert.equal((await e.call("GET", "/v1/sessions?profile=p3", e.k.admin)).json.find((x: any) => x.id === s.json.id).group, plain.id);
});

test("세션 옮기기: 주인만(관리자도 남의 세션은 403), 자기 묶음으로만(404), null은 빼기, 묶음을 지워도 세션 meta는 그대로", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const s = (await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" })).json.id;
  const g = (await make(e, e.k.alice, { profile: "p1", name: "a" })).json;
  const bobs = (await make(e, e.k.bob, { profile: "p1", name: "b" })).json;
  const mine = (await make(e, e.k.admin, { profile: "p1", name: "root" })).json;
  const move = (key: string, id: string, group: unknown) => e.call("PUT", `/v1/sessions/p1/${id}/group`, key, { group });
  const r = await move(e.k.alice, s, g.id);
  assert.deepEqual([r.status, r.json.group, r.json.id], [200, g.id, s]);
  assert.ok(!("extraPaths" in r.json));
  assert.equal((await move(e.k.admin, s, mine.id)).status, 403);
  assert.equal((await move(e.k.bob, s, bobs.id)).status, 403);
  for (const group of ["nope", bobs.id]) assert.deepEqual([(await move(e.k.alice, s, group)).status], [404]);
  assert.equal((await move(e.k.alice, "nope", g.id)).status, 404);
  for (const body of [{}, { group: "" }, { group: g.id, x: 1 }]) assert.equal((await e.call("PUT", `/v1/sessions/p1/${s}/group`, e.k.alice, body)).status, 400);
  const listed = async () => (await e.call("GET", "/v1/sessions?profile=p1", e.k.alice)).json.find((x: any) => x.id === s);
  assert.equal((await listed()).group, g.id);
  assert.equal((await e.call("DELETE", `/v1/session-groups/p1/${g.id}`, e.k.alice)).status, 204);
  assert.equal((await listed()).group, g.id, "deleting a group rewrites no session");
  const out = await move(e.k.alice, s, null);
  assert.equal(out.status, 200);
  assert.ok(!("group" in out.json));
  assert.ok(!("group" in (await listed())));
});

test("믿을 수 없는 묶음 파일(JSON 아님, 모양 틀림, 다른 owner)은 모든 경로가 같은 422로 거절하고 파일은 그대로", async () => {
  const BROKEN = "session group file is broken; an operator must fix or remove it";
  for (const bad of ["{not json", "", "null", '{"owner":"alice","groups":[null]}', '{"owner":"alice","groups":[{"id":"x"}]}', '{"owner":"alice","groups":{}}', '{"owner":"bob","groups":[]}']) {
    const e = await mkEnv({ maxActive: [5] });
    const s = (await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" })).json.id;
    const g = (await make(e, e.k.alice, { profile: "p1", name: "a" })).json;
    const dir = path.join(e.p.sessionGroupsDir, "p1");
    const f = path.join(dir, readdirSync(dir).find((x) => x.endsWith(".json"))!);
    writeFileSync(f, bad);
    const calls = [
      e.call("GET", "/v1/session-groups?profile=p1", e.k.alice),
      make(e, e.k.alice, { profile: "p1", name: "b" }),
      e.call("PUT", `/v1/session-groups/p1/${g.id}`, e.k.alice, { name: "c" }),
      e.call("DELETE", `/v1/session-groups/p1/${g.id}`, e.k.alice),
      e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1", group: g.id }),
      e.call("PUT", `/v1/sessions/p1/${s}/group`, e.k.alice, { group: g.id }),
    ];
    for (const r of await Promise.all(calls)) assert.deepEqual([r.status, r.json.error], [422, BROKEN], bad);
    assert.equal(readFileSync(f, "utf8"), bad, "the file is never overwritten");
    assert.equal((await e.call("PUT", `/v1/sessions/p1/${s}/group`, e.k.alice, { group: null })).status, 200, "taking out of a group reads no file");
  }
});

test("묶음 이름은 C1 제어 문자(U+0085)도 거절", async () => {
  const e = await mkEnv({ maxActive: [5] });
  assert.equal((await make(e, e.k.alice, { profile: "p1", name: "a\u0085b" })).status, 400);
  assert.equal((await make(e, e.k.alice, { profile: "p1", name: "a\u009fb" })).status, 400);
  assert.equal((await make(e, e.k.alice, { profile: "p1", name: "a b" })).status, 201); // NBSP is not a control character
});

test("같은 관문 프로세스에서 동시에 만들기: 49개일 때 하나만 더 되고, 같은 이름은 하나만 201", async () => {
  const e = await mkEnv({ maxActive: [5] });
  for (let i = 0; i < 49; i++) assert.equal((await make(e, e.k.alice, { profile: "p1", name: `g${i}` })).status, 201);
  const rs = await Promise.all(Array.from({ length: 6 }, (_, i) => make(e, e.k.alice, { profile: "p1", name: `new${i}` })));
  assert.deepEqual(rs.map((r) => r.status).sort(), [201, 422, 422, 422, 422, 422]);
  assert.equal((await groups(e, e.k.alice)).length, 50);
  const e2 = await mkEnv({ maxActive: [5] });
  const same = await Promise.all(Array.from({ length: 6 }, () => make(e2, e2.k.alice, { profile: "p1", name: "same" })));
  assert.deepEqual(same.map((r) => r.status).sort(), [201, 409, 409, 409, 409, 409]);
  assert.equal((await groups(e2, e2.k.alice)).length, 1);
});
