import { test } from "node:test";
import assert from "node:assert/strict";
import { fromHash, GROUPS, groupsFor, tabsFor, topOf, VIEWS } from "../../desktop/web/src/views.ts";

test("views: 주소의 #이름으로 화면을 연다. 관리자가 아니면 관리 화면은 채팅으로", () => {
  assert.equal(fromHash("#settings", false), "settings");
  assert.equal(fromHash("#library", false), "library");
  assert.equal(fromHash("#users", true), "users");
  assert.equal(fromHash("#users", false), "chat");
  assert.equal(fromHash("#nope", true), "chat");
  assert.equal(fromHash("", true), "chat");
});

test("views: 관리 탭은 열아홉 화면을 한 번씩 묶는다(Pi 버전은 앱에서만)", () => {
  const admin = GROUPS.flatMap(([, vs]) => vs);
  assert.equal(admin.length, 19);
  assert.equal(new Set(admin).size, 19);
  assert.deepEqual(groupsFor(true), GROUPS);
  const plain = groupsFor(false).flatMap(([, vs]) => vs);
  assert.equal(plain.length, 18);
  assert.ok(!plain.includes("piVersions"));
  assert.equal(fromHash("#piVersions", true, true), "piVersions");
  assert.equal(fromHash("#piVersions", true), "chat");
  assert.equal(fromHash("#piVersions", false, true), "chat");
  for (const v of Object.keys(VIEWS) as (keyof typeof VIEWS)[]) assert.equal(topOf(v) === "admin", admin.includes(v as never), v);
});

test("views: 위쪽 메뉴는 권한에 따라 거른다", () => {
  const names = (me: { admin: boolean; chat: boolean }) => tabsFor(me).map(([t]) => t).join(",");
  assert.equal(names({ admin: true, chat: true }), "chat,library,admin,settings");
  assert.equal(names({ admin: false, chat: true }), "chat,library,settings");
  assert.equal(names({ admin: true, chat: false }), "chat,library,admin,settings");
  assert.equal(names({ admin: false, chat: false }), "settings");
});
