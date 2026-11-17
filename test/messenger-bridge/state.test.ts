import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createState, fileKey } from "../../src/messenger-bridge/state.ts";

const made: string[] = [];
const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), "bridge-state-"));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

test("연결을 쓰고 다시 읽음, 새 State에서도 같음", async () => {
  const root = fresh();
  const saved = await createState(root).setBinding({ conversation: "room/1", profile: "p1", session: "s1", lot: "L1" });
  const back = await createState(root).getBinding("room/1");
  assert.deepEqual(back, saved);
  assert.match(saved.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.ok(existsSync(join(root, "agent/bridge/conversations", fileKey("room/1") + ".json")));
  assert.match(fileKey("room/1"), /^[0-9a-f]{32}$/);
});

test("lot 없는 연결에는 lot 키가 없음", async () => {
  const root = fresh();
  const b = await createState(root).setBinding({ conversation: "c", profile: "p1", session: "s1" });
  assert.equal("lot" in b, false);
  const onDisk = JSON.parse(readFileSync(join(root, "agent/bridge/conversations", fileKey("c") + ".json"), "utf8"));
  assert.equal("lot" in onDisk, false);
});

test("없는 대화방은 null", async () => {
  assert.equal(await createState(fresh()).getBinding("nope"), null);
});

test("다시 쓰면 덮어씀", async () => {
  const root = fresh();
  const s = createState(root);
  await s.setBinding({ conversation: "c", profile: "p1", session: "s1", lot: "L1" });
  await s.setBinding({ conversation: "c", profile: "p1", session: "s2" });
  const b = await s.getBinding("c");
  assert.equal(b?.session, "s2");
  assert.equal("lot" in (b ?? {}), false);
});

test("파일 안의 대화방이 다르면 null", async () => {
  const root = fresh();
  mkdirSync(join(root, "agent/bridge/conversations"), { recursive: true });
  writeFileSync(
    join(root, "agent/bridge/conversations", fileKey("a") + ".json"),
    JSON.stringify({ conversation: "b", profile: "p1", session: "s1", updatedAt: "x" }),
  );
  assert.equal(await createState(root).getBinding("a"), null);
});

test("claim은 한 번만 true", async () => {
  const s = createState(fresh());
  assert.equal(await s.claim("m1"), true);
  assert.equal(await s.claim("m1"), false);
  assert.equal(await s.claim("m2"), true);
});

test("State 둘이 동시에 claim해도 하나만 true", async () => {
  const root = fresh();
  const a = createState(root);
  const b = createState(root);
  const results = await Promise.all(
    Array.from({ length: 20 }, (_, i) => (i % 2 ? b : a).claim("same-id")),
  );
  assert.equal(results.filter((r) => r === true).length, 1);
});

test("sweepSeen은 오래된 것만 지움", async () => {
  const root = fresh();
  const s = createState(root);
  assert.equal(await s.sweepSeen(), 0);
  await s.claim("old");
  await s.claim("new");
  const eightDaysAgo = (Date.now() - 8 * 24 * 3600 * 1000) / 1000;
  utimesSync(join(root, "agent/bridge/seen", fileKey("old")), eightDaysAgo, eightDaysAgo);
  assert.equal(await s.sweepSeen(), 1);
  assert.equal(await s.claim("old"), true);
  assert.equal(await s.claim("new"), false);
});

test("sweepSeen은 빈 루트에서 0", async () => {
  assert.equal(await createState(fresh()).sweepSeen(), 0);
});
