import { test } from "node:test";
import assert from "node:assert/strict";
import { readKeys, removeKeys, setKeys } from "../../src/shared/env-file.ts";

test("주석 처리된 같은 키는 두고 새 줄을 더함", () => {
  const out = setKeys("# MAX_ACTIVE=50\nA=1\n", { MAX_ACTIVE: "80" });
  assert.equal(out, "# MAX_ACTIVE=50\nA=1\nMAX_ACTIVE=80\n");
  assert.equal(readKeys(out).MAX_ACTIVE, "80");
});

test("있는 줄은 그 자리에서 바꾸고 다른 줄과 주석은 그대로", () => {
  assert.equal(setKeys("# c\nA=1\nB=2\n", { A: "9" }), "# c\nA=9\nB=2\n");
});

test("CRLF 유지", () => {
  assert.equal(setKeys("A=1\r\nB=2\r\n", { A: "9", C: "3" }), "A=9\r\nB=2\r\nC=3\r\n");
});

test("BOM은 읽을 때만 떼고 쓸 때는 유지", () => {
  assert.equal(setKeys("\uFEFFA=1\n", { A: "2" }), "\uFEFFA=2\n");
  assert.equal(removeKeys("\uFEFFA=1\nB=2\n", ["A"]), "\uFEFFB=2\n");
  assert.equal(readKeys("\uFEFFA=1\n").A, "1");
});

test("removeKeys는 활성 줄만 지움", () => {
  assert.equal(removeKeys("# A=1\nA=2\nB=3\n", ["A"]), "# A=1\nB=3\n");
});

test("안전하지 않은 값은 throw", () => {
  assert.throws(() => setKeys("", { A: "a b" }));
});

test("주소에 쓰는 :/%~@는 그대로 쓰고 읽히며 이웃 키는 그대로, #·공백·따옴표·=·$는 거절", () => {
  const url = "https://a.b:4873/~x/%7Ey@z-1";
  const out = setKeys("# c\nA=1\nB=2\n", { U: url });
  assert.equal(out, "# c\nA=1\nB=2\nU=" + url + "\n");
  assert.deepEqual(readKeys(out), { A: "1", B: "2", U: url });
  assert.equal(setKeys(out, { U: "http://h/" }), "# c\nA=1\nB=2\nU=http://h/\n");
  for (const bad of ["a#b", "a b", 'a"b', "a'b", "a=b", "a$b"]) assert.throws(() => setKeys("", { A: bad }), bad);
});
