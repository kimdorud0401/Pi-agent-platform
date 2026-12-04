import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { test } from "node:test";
// @ts-expect-error plain JS modules without type declarations
import { isReady, waitReady } from "../../desktop/lib/readiness.mjs";

const listen = <T extends net.Server>(s: T) => new Promise<T>((res) => s.listen(0, "127.0.0.1", () => res(s)));
const portOf = (s: net.Server) => (s.address() as net.AddressInfo).port;
const gateway = (status: number) => listen(http.createServer((_q, r) => { r.statusCode = status; r.end(); }));

test("준비 확인: 관문 200과 에이전트 포트 접속이 둘 다 되어야 함", async () => {
  const agent = await listen(net.createServer());
  const gw = await gateway(200), sick = await gateway(503), agentPort = portOf(agent);
  try {
    assert.equal(await isReady(portOf(gw), agentPort), true);
    assert.equal(await isReady(portOf(sick), agentPort), false);
    await new Promise((r) => agent.close(r));
    assert.equal(await isReady(portOf(gw), agentPort), false);
  } finally { gw.close(); sick.close(); }
});

test("waitReady: 에이전트 서버가 늦게 듣기 시작해도 기다림", async () => {
  const gw = await gateway(200);
  const probe = await listen(net.createServer());
  const agentPort = portOf(probe);
  await new Promise((r) => probe.close(r));
  let late: net.Server | undefined;
  setTimeout(() => { late = net.createServer().listen(agentPort, "127.0.0.1"); }, 500);
  try {
    assert.equal(await waitReady({ gatewayPort: portOf(gw), agentPort, timeoutMs: 5000, intervalMs: 50, runnerGone: () => false }), "ready");
  } finally { gw.close(); late?.close(); }
});

test("waitReady: 시간이 넘으면 timeout, 실행기가 없어졌으면 바로 runnerExit", async () => {
  const gw = await gateway(200);
  try {
    assert.equal(await waitReady({ gatewayPort: portOf(gw), agentPort: 1, timeoutMs: 300, intervalMs: 50, runnerGone: () => false }), "timeout");
    assert.equal(await waitReady({ gatewayPort: portOf(gw), agentPort: 1, timeoutMs: 5000, intervalMs: 50, runnerGone: () => true }), "runnerExit");
  } finally { gw.close(); }
});
