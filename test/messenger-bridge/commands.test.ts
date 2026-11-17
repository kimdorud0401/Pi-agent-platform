import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createHandler, HELP } from "../../src/messenger-bridge/commands.ts";
import { gatewayClient, type Gw } from "../../src/messenger-bridge/gateway-client.ts";
import { createState } from "../../src/messenger-bridge/state.ts";
import { freePort, mkEnv, sleep } from "../gateway/env.ts";

const e = await mkEnv({ maxActive: [5] });
const gwUrl = "http://127.0.0.1:" + e.port;
const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function mk(key = e.k.alice, over: Record<string, unknown> = {}, dir?: string, url = gwUrl) {
  const root = dir ?? mkdtempSync(join(tmpdir(), "bridge-cmd-"));
  if (!dir) dirs.push(root);
  const state = createState(root);
  const calls: string[] = [];
  const inner = gatewayClient({ url, key });
  const gw: Gw = (m, p, b, t) => { calls.push(m + " " + p); return inner(m, p, b, t); };
  const h = createHandler({ gw, state, defaultProfile: "p1", replyTimeoutSec: 30, ...over } as any);
  return { h, state, calls, root };
}
const say = (h: ReturnType<typeof mk>["h"], text: string, conversation = "c1") => h({ id: randomUUID(), conversation, user: "u1", text });
const base = (lot: string) => e.call("POST", "/v1/sessions", e.k.writer, { profile: "p1", lot, base: true });

test("/lot은 복사본을 만들어 연결하고 글을 보내면 답이 옴", async () => {
  await base("L1");
  const { h, state } = mk();
  await say(h, "/lot L1");
  const b = await state.getBinding("c1");
  assert.equal(b?.profile, "p1");
  assert.equal(b?.lot, "L1");
  assert.notEqual(b?.session, "lot-L1");
  const list = await e.call("GET", "/v1/sessions?profile=p1&lot=L1", e.k.alice);
  const s = list.json.find((x: any) => x.id === b!.session);
  assert.equal(s.kind, "copy");
  assert.equal(s.source, "lot-L1");
  assert.equal(s.owner, "alice");
  const r = await say(h, "hello");
  assert.equal(r.text, "echo: hello");
  assert.equal(r.session, b!.session);
});

test("재시작 뒤에도 같은 세션", async () => {
  await base("L1");
  const a = mk();
  await say(a.h, "/lot L1");
  const id = (await a.state.getBinding("c1"))!.session;
  const b = mk(e.k.alice, {}, a.root);
  assert.equal((await say(b.h, "again")).text, "echo: again");
  assert.ok(b.calls.some((c) => c.includes(id)));
});

test("대화방마다 연결이 다름", async () => {
  await base("L1");
  const { h, calls } = mk();
  await say(h, "/lot L1");
  const n = calls.length;
  assert.equal((await say(h, "hi", "c2")).text, HELP);
  assert.equal(calls.length, n);
});

test("/lot에 프로파일을 주면 그 프로파일", async () => {
  const { h, state } = mk(e.k.admin);
  await say(h, "/lot L2 p2");
  const b = await state.getBinding("c1");
  assert.equal(b?.profile, "p2");
  assert.equal(b?.lot, "L2");
});

test("기준 세션이 없고 권한도 없으면 이유를 알리고 연결은 그대로", async () => {
  const { h, state } = mk();
  await say(h, "/new");
  const before = await state.getBinding("c1");
  const r = await say(h, "/lot NOPE");
  assert.match(r.text, /기준 세션/);
  assert.match(r.text, /관리자/);
  assert.deepEqual(await state.getBinding("c1"), before);
});

test("/new", async () => {
  const { h, state } = mk();
  await say(h, "/new");
  const b = await state.getBinding("c1");
  assert.ok(b && !("lot" in b));
  assert.equal((await say(h, "x")).text, "echo: x");
  const r = await say(h, "/new p2");
  assert.match(r.text, /권한/);
  assert.deepEqual(await state.getBinding("c1"), b);
});

test("/where", async () => {
  await base("L1");
  const { h, state } = mk();
  assert.match((await say(h, "/where")).text, /연결된 세션이 없습니다/);
  await say(h, "/lot L1");
  const t = (await say(h, "/where")).text;
  assert.match(t, /p1/);
  assert.ok(t.includes((await state.getBinding("c1"))!.session));
  assert.match(t, /L1/);
});

test("/stop", async () => {
  const { h } = mk(e.k.alice, { replyTimeoutSec: 20 });
  assert.equal((await say(h, "/stop")).text, HELP);
  await say(h, "/new");
  let done = false;
  const p = say(h, "__hang__").finally(() => { done = true; });
  const t0 = Date.now();
  while (!done) {
    assert.match((await say(h, "/stop")).text, /중단/);
    await sleep(300);
    assert.ok(Date.now() - t0 < 5000);
  }
  await p;
});

test("/help는 도움말, 명령이 아닌 /글은 에이전트에게", async () => {
  const { h, calls } = mk();
  assert.equal((await say(h, "/help")).text, HELP);
  assert.equal(calls.length, 0);
  for (const c of ["/lot", "/new", "/stop", "/where"]) assert.ok(HELP.includes(c));
  await say(h, "/new");
  assert.equal((await say(h, "/data/x.log 봐줘")).text, "echo: /data/x.log 봐줘");
  assert.equal((await say(h, "/lots")).text, "echo: /lots");
});

test("나쁜 이름은 관문에 닿지 않음", async () => {
  const { h, calls } = mk();
  const hits = e.hitCount();
  for (const t of ["/lot ../../admin", "/lot L1 a/b", "/new ..", "/lot " + "x".repeat(65)]) {
    assert.match((await say(h, t)).text, /^오류/);
  }
  assert.equal(calls.length, 0);
  assert.equal(e.hitCount(), hits);
});

test("기본 프로파일이 없으면 프로파일을 요구", async () => {
  const { h, calls } = mk(e.k.alice, { defaultProfile: undefined });
  assert.match((await say(h, "/new")).text, /프로파일/);
  assert.equal(calls.length, 0);
});

test("오류 글", async () => {
  const { h, state } = mk();
  await say(h, "/new");
  const b = (await state.getBinding("c1"))!;
  await e.call("DELETE", `/v1/sessions/${b.profile}/${b.session}`, e.k.admin);
  assert.match((await say(h, "hi")).text, /\/lot/);

  const e0 = await mkEnv({ maxActive: [] });
  const m0 = mk(e0.k.alice, {}, undefined, "http://127.0.0.1:" + e0.port);
  assert.match((await say(m0.h, "/new")).text, /잠시 뒤 다시/);

  const t = mk(e.k.alice, { replyTimeoutSec: 1 });
  await say(t.h, "/new");
  assert.match((await say(t.h, "__hang__")).text, /잠시 뒤 다시/);

  assert.match((await say(mk("ak_bad").h, "/new")).text, /관리자/);

  const port = await freePort();
  const down = mk(e.k.alice, {}, undefined, "http://127.0.0.1:" + port);
  const r = await say(down.h, "/new");
  assert.match(r.text, /잠시 뒤 다시/);
  assert.ok(!r.text.includes("127.0.0.1") && !r.text.includes(String(port)));
});

test("gatewayClient", async () => {
  const gw = gatewayClient({ url: gwUrl, key: e.k.alice });
  const r = await gw("GET", "/v1/profiles");
  assert.equal(r.status, 200);
  assert.equal(r.body[0].name, "p1");
  const { h, state } = mk();
  await say(h, "/new");
  const b = (await state.getBinding("c1"))!;
  assert.deepEqual(await gw("POST", `/v1/sessions/${b.profile}/${b.session}/abort`), { status: 204, body: undefined });
  const port = await freePort();
  assert.deepEqual(await gatewayClient({ url: "http://127.0.0.1:" + port, key: "k" })("GET", "/x"), { status: 0, body: undefined });
  const srv = net.createServer(() => {}).listen(0, "127.0.0.1");
  await new Promise((res) => srv.once("listening", res));
  const t0 = Date.now();
  const slow = await gatewayClient({ url: "http://127.0.0.1:" + (srv.address() as net.AddressInfo).port, key: "k" })("GET", "/x", undefined, 200);
  srv.close();
  assert.equal(slow.status, 0);
  assert.ok(Date.now() - t0 < 1000);
});

test("관문 오류 본문의 문자열만 글에 실리고, 그 밖의 본문은 실리지 않음", async () => {
  const mkH = (r: any) => createHandler({ gw: async () => r, state: createState(mkdtempSync(join(tmpdir(), "bridge-cmd-"))), defaultProfile: "p1", replyTimeoutSec: 5 });
  assert.match((await say(mkH({ status: 500, body: { error: "boom-reason" } }), "/new")).text, /boom-reason/);
  const b = await say(mkH({ status: 500, body: "<html>10.1.2.3 secret</html>" }), "/new");
  assert.ok(!b.text.includes("10.1.2.3") && !b.text.includes("secret"));
  const c = await say(mkH({ status: 500, body: { error: { host: "10.1.2.3" } } }), "/new");
  assert.ok(!c.text.includes("10.1.2.3"));
  const d = await say(mkH({ status: 0, body: { error: "connect ECONNREFUSED 10.1.2.3:80" } }), "/new");
  assert.ok(!d.text.includes("10.1.2.3"));
});

test("관문 2xx 응답에 문자열 id가 없으면 연결을 바꾸지 않고 오류 글", async () => {
  const state = createState(mkdtempSync(join(tmpdir(), "bridge-cmd-")));
  await state.setBinding({ conversation: "c1", profile: "p1", session: "good" });
  const before = await state.getBinding("c1");
  for (const body of [{}, { id: 7 }, undefined]) {
    const h = createHandler({ gw: async () => ({ status: 201, body }), state, defaultProfile: "p1", replyTimeoutSec: 5 });
    for (const t of ["/new", "/lot L1"]) {
      const r = await say(h, t);
      assert.equal(r.text, "오류: 요청을 처리하지 못했습니다 (상태 502).");
      assert.deepEqual(await state.getBinding("c1"), before);
    }
  }
});
