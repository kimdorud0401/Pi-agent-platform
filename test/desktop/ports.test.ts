import assert from "node:assert/strict";
import net from "node:net";
import { test } from "node:test";
// @ts-expect-error plain JS modules without type declarations
import { pickPort, pickPorts } from "../../desktop/lib/ports.mjs";

const hold = (port = 0) => new Promise<net.Server>((res) => { const s = net.createServer().listen(port, "127.0.0.1", () => res(s)); });
const portOf = (s: net.Server) => (s.address() as net.AddressInfo).port;

test("pickPort: 비어 있으면 원하는 포트, 쓰이고 있으면 다른 포트", async () => {
  const probe = await hold();
  const free = portOf(probe);
  await new Promise((r) => probe.close(r));
  assert.equal(await pickPort(free), free);

  const taken = await hold();
  try {
    const other = await pickPort(portOf(taken));
    assert.notEqual(other, portOf(taken));
    assert.ok(other > 0);
  } finally { taken.close(); }
});

test("pickPorts: 둘은 서로 다름", async () => {
  const taken = await hold();
  try {
    const p = await pickPorts(portOf(taken), portOf(taken));
    assert.notEqual(p.gateway, p.agent);
  } finally { taken.close(); }
});
