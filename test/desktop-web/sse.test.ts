import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSse } from "../../desktop/web/src/sse.ts";

const collect = () => { const got: unknown[] = []; return { got, p: parseSse((e) => got.push(e)) }; };

test("reassembles chunks split anywhere", () => {
  const { got, p } = collect();
  for (const c of ['data: {"a"', ":1}\n", '\ndata: {"b":2}\n\n']) p.push(c);
  assert.deepEqual(got, [{ a: 1 }, { b: 2 }]);
});
test("several blocks in one chunk, CRLF ok", () => {
  const { got, p } = collect();
  p.push('data: {"a":1}\n\ndata: {"b":2}\r\n\r\n');
  assert.deepEqual(got, [{ a: 1 }, { b: 2 }]);
});
test("ignores comment/ping blocks and lines", () => {
  const { got, p } = collect();
  p.push(': ping\n\n: x\ndata: {"a":1}\n\n');
  assert.deepEqual(got, [{ a: 1 }]);
});
test("skips malformed JSON without throwing", () => {
  const { got, p } = collect();
  p.push('data: {oops\n\ndata: {"a":1}\n\n');
  assert.deepEqual(got, [{ a: 1 }]);
});
test("end() flushes an unterminated final block", () => {
  const { got, p } = collect();
  p.push('data: {"a":1}');
  p.end();
  assert.deepEqual(got, [{ a: 1 }]);
});
