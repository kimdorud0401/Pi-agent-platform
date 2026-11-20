import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeLine, detectHead, encodingName, pickEncoding, tryDecode } from "../../src/log-structurer/decode.ts";

const b = (...x: number[]) => Uint8Array.from(x);
const C = ["utf-8", "euc-kr"];

test("euc-kr은 CP949: 확장 글자 똠(8C 63)·뷁(94 EE)과 KS 글자 한(C7 D1), C1 바이트는 실패", () => {
  assert.equal(tryDecode(b(0x8c, 0x63, 0x94, 0xee, 0xc7, 0xd1, 0x41), "euc-kr"), "똠뷁한A");
  assert.equal(tryDecode(b(0xc6, 0x52), "euc-kr"), "힣"); // UHC 확장의 마지막 칸
  assert.equal(tryDecode(b(0x8c), "euc-kr"), null);
  assert.equal(tryDecode(b(0x80, 0x41), "euc-kr"), null);
  assert.equal(tryDecode(b(0xc6, 0x53), "euc-kr"), null);
  assert.equal(encodingName("windows-949"), "euc-kr");
  assert.throws(() => encodingName("cp949"));
});

test("줄 디코딩: 파일 인코딩 → 다른 후보 [enc:] → 구간별 → \\xNN [bytes], U+FFFD 없음", () => {
  const han = Buffer.from("한글 ok", "utf8");
  assert.deepEqual(decodeLine(han, "utf-8", C), { text: "한글 ok" });
  assert.deepEqual(decodeLine(b(0xc7, 0xd1, 0x20, 0x8c, 0x63), "utf-8", C), { text: "한 똠", tag: "enc:euc-kr" });
  // 한 줄에 UTF-8 한과 CP949 똠(뒤 바이트가 ASCII)이 섞임
  assert.deepEqual(decodeLine(Buffer.concat([Buffer.from("한 ", "utf8"), b(0x8c, 0x63)]), "utf-8", C), { text: "한 똠", tag: "enc:euc-kr" });
  const bad = decodeLine(b(0x61, 0xff, 0xfe, 0x62), "utf-8", C);
  assert.deepEqual(bad, { text: "a\\xFF\\xFEb", tag: "bytes" });
  assert.ok(!bad.text.includes("�"));
  // UTF-16에서 못 읽는 줄은 전체를 \xNN
  assert.deepEqual(decodeLine(b(0x00, 0xd8, 0x41, 0x00), "utf-16le", C), { text: "\\x00\\xD8\\x41\\x00", tag: "bytes" });
});

test("잘린 긴 줄: 끝의 덜 된 글자는 떼고 읽음", () => {
  const cut = Buffer.from("가나", "utf8").subarray(0, 5); // 나의 앞 2바이트까지
  assert.deepEqual(decodeLine(cut, "utf-8", C, true), { text: "가" });
  assert.equal(decodeLine(cut, "utf-8", C, false).tag, "bytes");
});

test("머리 감지: BOM과 0x00 비율", () => {
  assert.equal(detectHead(b(0xef, 0xbb, 0xbf, 0x61)), "utf-8");
  assert.equal(detectHead(b(0xff, 0xfe, 0x61, 0x00)), "utf-16le");
  assert.equal(detectHead(b(0xfe, 0xff, 0x00, 0x61)), "utf-16be");
  assert.equal(detectHead(Buffer.from("abc\n", "utf16le")), "utf-16le");
  assert.equal(detectHead(Buffer.from("abc\n")), undefined);
});

test("범위 감지: 실패 최소 후보, ASCII뿐이면 미정, 절반 넘게 다른 후보로 읽히면 전환", () => {
  const u = Buffer.from("한글", "utf8"), k = b(0xc7, 0xd1);
  assert.equal(pickEncoding([Buffer.from("abc")], C), undefined);
  assert.equal(pickEncoding([u, Buffer.from("x")], C), "utf-8");
  assert.equal(pickEncoding([k, k, u], C), "euc-kr");
  assert.equal(pickEncoding([k, u], C), "utf-8"); // 같으면 목록 순서
  assert.equal(pickEncoding([k, k, u], C, "utf-8"), "euc-kr");
  assert.equal(pickEncoding([k, u], C, "utf-8"), "utf-8"); // 절반은 넘지 않음
});
