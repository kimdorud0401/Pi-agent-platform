import { test } from "node:test";
import assert from "node:assert/strict";
import { errText } from "../../desktop/web/src/api.ts";
import { loginErrorText } from "../../desktop/web/src/login-error.ts";

const ORIGIN = "http://127.0.0.1:8080";

test("로그인 403: 출처 불일치는 접속 주소 안내, 정지 계정만 '정지된 계정입니다'", () => {
  const cross = loginErrorText(403, "cross-site request", "password", ORIGIN);
  assert.match(cross, /PUBLIC_URL/);
  assert.ok(cross.includes(ORIGIN));
  assert.ok(!cross.includes("정지"));
  assert.equal(loginErrorText(403, "account disabled", "password", ORIGIN), "정지된 계정입니다");
  assert.equal(loginErrorText(403, "account disabled", "key", ORIGIN), "정지된 계정입니다");
});

test("로그인 그 밖의 상태: 401은 모드별, 429는 잠금, 나머지는 서버 문구", () => {
  assert.equal(loginErrorText(401, "unauthorized", "password", ORIGIN), "아이디 또는 비밀번호가 틀립니다");
  assert.equal(loginErrorText(401, "unauthorized", "key", ORIGIN), "인증키가 맞지 않습니다");
  assert.equal(loginErrorText(429, "too many attempts, try again later", "password", ORIGIN), "시도가 너무 많습니다. 5분 뒤 다시 하세요");
  assert.equal(loginErrorText(503, "user store unavailable", "password", ORIGIN), "user store unavailable");
});

test("errText: 로그인 뒤 요청의 출처 불일치 403도 접속 주소 안내", () => {
  assert.match(errText({ status: 403, message: "cross-site request" }), /PUBLIC_URL/);
  assert.equal(errText({ status: 403, message: "admin only" }), "권한이 없습니다 (403)");
});
