import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error a plain JS module without type declarations
import { glibcNeeded, nodeProblem } from "../../desktop/lib/portable-node.mjs";

const elf = (...names: string[]) => Buffer.from(`\x7fELF\0${names.join("\0")}\0`, "latin1");

test("glibcNeeded: 가장 높은 GLIBC 판을 숫자로 고르고, 없으면 null", () => {
  assert.deepEqual(glibcNeeded(elf("GLIBC_2.9", "GLIBC_2.28", "GLIBC_2.2.5", "GLIBC_PRIVATE", "GLIBCXX_3.4.30")), [2, 28]);
  assert.equal(glibcNeeded(elf("x")), null);
});

test("nodeProblem: RHEL 8(glibc 2.28)에서 뜨는 node만 통과", () => {
  const p = (file: Buffer, variables = {}) => nodeProblem({ exec: "/n/node", file, variables });
  assert.equal(p(elf("GLIBC_2.28"), { node_shared: false, node_shared_openssl: "false" }), "");
  assert.match(p(elf("GLIBC_2.38")), /^\/n\/node needs glibc 2\.38, newer than 2\.28; .*nodejs\.org$/);
  assert.match(p(elf("GLIBC_2.17"), { node_shared_openssl: true }), /own libraries \(node_shared_openssl\)/);
  assert.match(p(elf()), /names no glibc version/);
});
