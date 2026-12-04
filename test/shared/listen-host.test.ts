import assert from "node:assert/strict";
import { test } from "node:test";
import { listenHost } from "../../src/shared/listen-host.ts";

test("LISTEN_HOST: 비었거나 없으면 0.0.0.0", () => {
  assert.equal(listenHost({}), "0.0.0.0");
  assert.equal(listenHost({ LISTEN_HOST: "" }), "0.0.0.0");
  assert.equal(listenHost({ LISTEN_HOST: "  " }), "0.0.0.0");
});

test("LISTEN_HOST: IP 주소는 그대로(IPv4, IPv6)", () => {
  assert.equal(listenHost({ LISTEN_HOST: "127.0.0.1" }), "127.0.0.1");
  assert.equal(listenHost({ LISTEN_HOST: " 192.168.0.5 " }), "192.168.0.5");
  assert.equal(listenHost({ LISTEN_HOST: "::1" }), "::1");
});

test("LISTEN_HOST: IP 주소가 아니면 거절", () => {
  for (const v of ["localhost", "example.com", "127.0.0.1:80", "999.1.1.1"]) assert.throws(() => listenHost({ LISTEN_HOST: v }), /invalid LISTEN_HOST/, v);
});
