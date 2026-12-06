import { test } from "node:test";
import assert from "node:assert/strict";
import { busyText, installConfirm, loginAfterRemoval, removeConfirm, takesOverLogin, testedBadge } from "../../desktop/web/src/admin/pi-versions.ts";

test("pi-versions: 진행 중 문구는 설치와 삭제를 나눈다", () => {
  assert.equal(busyText({ kind: "install", version: "1.6.1", since: 0 }), "Pi 1.6.1 버전을 설치하는 중입니다. 몇 분 걸릴 수 있습니다.");
  assert.equal(busyText({ kind: "remove", version: "1.6.1", since: 0 }), "Pi 1.6.1 버전을 지우는 중입니다.");
});

test("pi-versions: 시험한 버전과 시험하지 않은 버전의 배지, 지우기 확인 문구", () => {
  assert.deepEqual(testedBadge(true), { className: "badge success", text: "시험함" });
  assert.deepEqual(testedBadge(false), { className: "badge warn", text: "시험하지 않은 버전" });
  assert.equal(removeConfirm("1.6.1"), "Pi 1.6.1 버전을 지울까요? 다시 쓰려면 새로 설치해야 합니다.");
});

test("pi-versions: 설치된 어느 버전보다 높은 버전만 구독 로그인을 넘겨받음(숫자 순서)", () => {
  assert.equal(takesOverLogin("1.9.0", ["1.8.0", "1.5.2"]), true);
  assert.equal(takesOverLogin("1.10.0", ["1.9.0", "1.8.0"]), true); // not string order
  assert.equal(takesOverLogin("2.0.0", ["1.10.0"]), true);
  assert.equal(takesOverLogin("1.9.0", ["1.10.0", "1.5.2"]), false);
  assert.equal(takesOverLogin("1.8.0", ["1.8.0"]), false);
  assert.equal(takesOverLogin("1.6.1", ["1.8.0", "1.5.2"]), false);
  assert.equal(takesOverLogin("1.9.0", []), false);
  assert.equal(takesOverLogin("1.9.0", ["1.8.0", "custom"]), true); // a hand-made folder name is below every version in the gateway, not "unknown"
  assert.equal(takesOverLogin("1.7.0", ["1.8.0", "custom"]), false);
  assert.equal(takesOverLogin("1.9.0", ["custom"]), true);
  assert.equal(installConfirm("1.9.0"), "Pi 1.9.0 버전을 설치할까요? 설치된 어느 버전보다 높아, 설치하면 구독 로그인과 갱신이 이 버전의 코드로 바뀝니다.");
});

test("pi-versions: 가장 높은 버전을 지우면 구독 로그인이 갈 다음 버전을 확인 문구에 말함", () => {
  assert.equal(removeConfirm("1.8.0", ["1.8.0", "1.7.0", "1.5.2"]), "Pi 1.8.0 버전을 지울까요? 다시 쓰려면 새로 설치해야 합니다. 설치된 버전 가운데 가장 높아, 지우면 구독 로그인과 갱신이 Pi 1.7.0 버전의 코드로 바뀝니다.");
  assert.equal(loginAfterRemoval("1.10.0", ["1.9.0", "1.10.0", "custom"]), "1.9.0"); // numeric, not string order
  assert.equal(loginAfterRemoval("1.7.0", ["1.8.0", "1.7.0"]), null); // not the highest
  assert.equal(loginAfterRemoval("1.8.0", ["1.8.0", "custom"]), null); // no numbered version left
  assert.equal(loginAfterRemoval("1.8.0", ["1.8.0"]), null);
});
