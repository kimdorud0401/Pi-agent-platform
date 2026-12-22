import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { mkEnv } from "./env.ts";

const U = "/v1/admin/profile-tests";
const item = { question: "EQ1 알람 원인?", lot: "LOT-1", note: "파일이 있는데 못 찾음", must: [["진공 압력 저하", "vacuum low"], ["AL-1023"]], mustNot: ["모르겠"], files: ["overview.md"] };
const bare = { question: "q", must: [], mustNot: [], files: [] };

test("문항 묶음과 문항: 만들기·읽기·고치기·지우기, 감사 줄에 질문이 남지 않는다", async () => {
  const e = await mkEnv();
  const call = (m: string, u: string, b?: object) => e.call(m, U + u, e.k.admin, b);
  assert.deepEqual((await call("GET", "")).json, { sets: [], unreadable: [] });
  const made = await call("POST", "", { name: "진공 알람" });
  assert.equal(made.status, 201);
  const id = made.json.id, a = await call("POST", `/${id}/items`, item);
  assert.equal(a.status, 201);
  assert.deepEqual(a.json, { id: a.json.id, ...item });
  // Two admins adding at once: both items stay.
  const both = await Promise.all([1, 2].map((n) => call("POST", `/${id}/items`, { ...bare, question: `q${n}` })));
  assert.deepEqual(both.map((r) => r.status), [201, 201]);
  assert.equal((await call("GET", "")).json.sets[0].items, 3);

  // A change without lot and note removes them; the id stays.
  assert.deepEqual((await call("PUT", `/${id}/items/${a.json.id}`, bare)).json, { id: a.json.id, ...bare });
  assert.equal((await call("DELETE", `/${id}/items/${both[0]!.json.id}`)).status, 204);
  const s = (await call("PUT", `/${id}`, { name: "새 이름" })).json;
  assert.deepEqual([s.name, s.items.map((i: { question: string }) => i.question)], ["새 이름", ["q", "q2"]]);
  assert.deepEqual((await call("GET", `/${id}`)).json, s);

  assert.equal((await call("DELETE", `/${id}`)).status, 204);
  for (const [m, u, b] of [["GET", `/${id}`], ["DELETE", `/${id}`], ["PUT", `/${id}`, { name: "x" }], ["POST", `/${id}/items`, bare]] as const) assert.deepEqual([(await call(m, u, b)).status, m], [404, m]);
  assert.ok(!existsSync(path.join(e.p.profileTestsDir, `${id}.json`)));
  const audit = (await e.auditLines()).filter((l) => l.target === id);
  assert.ok(audit.some((l) => l.route === `${U}/:id/items` && l.method === "POST"));
  assert.ok(!JSON.stringify(audit).includes("알람 원인"));
});

test("문항: 검사와 권한", async () => {
  const e = await mkEnv();
  assert.equal((await e.call("GET", U, e.k.alice)).status, 403);
  assert.equal((await e.call("POST", U, e.k.alice, { name: "x" })).status, 403);
  const post = (u: string, b: object) => e.call("POST", U + u, e.k.admin, b);
  for (const name of ["", "  ", "두\n줄", "x".repeat(101)]) assert.deepEqual([name, (await post("", { name })).status], [name, 400]);
  const id = (await post("", { name: "a" })).json.id;
  const bad: object[] = [
    { ...bare, question: " " }, { ...bare, question: "x".repeat(20_001) }, { question: "q" }, { ...bare, extra: 1 },
    { ...bare, must: [[]] }, { ...bare, must: [["a|b"]] }, { ...bare, must: [[" "]] }, { ...bare, mustNot: [" "] }, { ...bare, mustNot: ["a\nb"] },
    { ...bare, files: Array(21).fill("a") }, { ...bare, lot: "../x" },
  ];
  for (const b of bad) assert.deepEqual([b, (await post(`/${id}/items`, b)).status], [b, 400]);
  assert.deepEqual((await e.call("PUT", `${U}/${id}/items/nope`, e.k.admin, bare)).json, { error: "test item not found" });
  assert.equal((await e.call("DELETE", `${U}/${id}/items/nope`, e.k.admin)).status, 404);
  assert.equal((await e.call("GET", `${U}/..%2Fx`, e.k.admin)).status, 404);
});

test("문항: 묶음 50개, 문항 100개까지. 깨진 파일은 목록에 알리고 덮어쓰지 않는다", async () => {
  const e = await mkEnv(), dir = e.p.profileTestsDir, uid = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
  mkdirSync(dir, { recursive: true });
  const put = (n: number, items: object[] = []) => writeFileSync(path.join(dir, `${uid(n)}.json`), JSON.stringify({ id: uid(n), name: `s${n}`, items, createdAt: "", updatedAt: "" }));
  put(1, Array.from({ length: 100 }, (_, i) => ({ id: String(i), ...bare })));
  writeFileSync(path.join(dir, `${uid(2)}.json`), "{");
  const full = await e.call("POST", `${U}/${uid(1)}/items`, e.k.admin, bare);
  assert.deepEqual([full.status, full.json], [422, { error: "at most 100 items in a test set" }]);
  const l = (await e.call("GET", U, e.k.admin)).json;
  assert.deepEqual([l.sets.length, l.unreadable], [1, [uid(2)]]);
  const broken = await e.call("PUT", `${U}/${uid(2)}`, e.k.admin, { name: "x" });
  assert.deepEqual([broken.status, broken.json], [500, { error: "test set file is broken" }]);
  for (let n = 3; n <= 50; n++) put(n);
  assert.deepEqual((await e.call("POST", U, e.k.admin, { name: "x" })).json, { error: "at most 50 test sets" });
});
