import { test } from "node:test";
import assert from "node:assert/strict";
import { busyText, removeConfirm, testedBadge } from "../../desktop/web/src/admin/pi-versions.ts";

test("pi-versions: 진행 중 문구는 설치와 삭제를 나눈다", () => {
  assert.equal(busyText({ kind: "install", version: "1.6.1", since: 0 }), "Pi 1.6.1 버전을 설치하는 중입니다. 몇 분 걸릴 수 있습니다.");
  assert.equal(busyText({ kind: "remove", version: "1.6.1", since: 0 }), "Pi 1.6.1 버전을 지우는 중입니다.");
});

test("pi-versions: 시험한 버전과 시험하지 않은 버전의 배지, 지우기 확인 문구", () => {
  assert.deepEqual(testedBadge(true), { className: "badge success", text: "시험함" });
  assert.deepEqual(testedBadge(false), { className: "badge warn", text: "시험하지 않은 버전" });
  assert.equal(removeConfirm("1.6.1"), "Pi 1.6.1 버전을 지울까요? 다시 쓰려면 새로 설치해야 합니다.");
});
