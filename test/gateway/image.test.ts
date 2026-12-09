import assert from "node:assert/strict";
import http from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { acquireLease } from "../../src/shared/lease.ts";
import { announce, fakeAgent, mkEnv } from "./env.ts";

const PNG = Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.from([0, 255, 128, 13, 10])]); // bytes that break if treated as text
// Raw bytes: the shared `call` helper decodes the body as UTF-8.
const raw = (port: number, url: string, key: string) => new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((res, rej) => {
  http.get({ host: "127.0.0.1", port, path: url, headers: { authorization: `Bearer ${key}` } }, (m) => {
    const parts: Buffer[] = [];
    m.on("data", (c) => parts.push(c)).on("end", () => res({ status: m.statusCode!, headers: m.headers, body: Buffer.concat(parts) }));
  }).on("error", rej);
});

test("image: 주인은 바이트 그대로와 네 헤더를 받고, 남의 세션은 기록 읽기와 같게 403, 감사 기록과 Pi 시작 없음", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const aid = (await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" })).json.id;
  const dir = e.p.sessionDir("p1", aid);
  mkdirSync(path.join(dir, "out"), { recursive: true });
  writeFileSync(path.join(dir, "out", "chart.png"), PNG);
  const url = `/v1/sessions/p1/${aid}/image?path=${encodeURIComponent("out/chart.png")}`;
  const before = (await e.auditLines()).length;
  const r = await raw(e.port, url, e.k.alice);
  assert.equal(r.status, 200);
  assert.ok(r.body.equals(PNG));
  assert.equal(r.headers["content-type"], "image/png");
  assert.equal(r.headers["x-content-type-options"], "nosniff");
  assert.equal(r.headers["content-security-policy"], "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  assert.equal(r.headers["cache-control"], "private, no-cache");
  assert.equal(r.headers["cross-origin-resource-policy"], "same-origin");
  assert.equal((await raw(e.port, url, e.k.admin)).status, 200); // admin may, as for the history
  // the same refusal as the history read for someone else's session
  const hist = await e.call("GET", `/v1/sessions/p1/${aid}/messages`, e.k.bob);
  const bob = await e.call("GET", url, e.k.bob);
  assert.equal(hist.status, 403);
  assert.equal(bob.status, 403);
  assert.deepEqual(bob.json, hist.json);
  assert.equal((await e.call("GET", url)).status, 401);
  assert.equal((await e.call("GET", `/v1/sessions/p1/nope/image?path=a.png`, e.k.alice)).status, 404);
  assert.equal((await e.auditLines()).length, before);
  assert.equal(e.agents[0]!.mgr.activeCount, 0);
});

test("image: 안전 헤더는 관문이 정한 값이고, 업스트림에서는 다섯 이미지 형식의 Content-Type만 받는다", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const aid = (await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" })).json.id;
  const f = await fakeAgent("image");
  announce(e, f.addr);
  assert.ok(await acquireLease(path.join(e.p.sessionDir("p1", aid), "lease.json"), "x", f.addr, 60_000));
  const url = `/v1/sessions/p1/${aid}/image?path=a.svg`;
  for (const type of ["image/svg+xml", "image/png", "image/jpeg", "image/gif", "image/webp"]) {
    f.hits.reply = type;
    const r = await raw(e.port, url, e.k.alice);
    assert.equal(r.status, 200, type);
    assert.equal(r.headers["content-type"], type);
    assert.equal(r.headers["x-content-type-options"], "nosniff");
    assert.equal(r.headers["content-security-policy"], "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    assert.equal(r.headers["cache-control"], "private, no-cache");
    assert.equal(r.headers["cross-origin-resource-policy"], "same-origin");
  }
  for (const type of ["text/html", "image/svg+xml; charset=utf-8", "image/bmp", ""]) {
    f.hits.reply = type;
    const r = await e.call("GET", url, e.k.alice);
    assert.equal(r.status, 404, type);
    assert.deepEqual(r.json, { error: "image not found" });
  }
});

test("image: 오류의 상태와 본문이 에이전트 서버 것 그대로", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const aid = (await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" })).json.id;
  const at = `/v1/sessions/p1/${aid}/image`;
  const miss = await e.call("GET", `${at}?path=none.png`, e.k.alice);
  assert.equal(miss.status, 404);
  assert.deepEqual(miss.json, { error: "image not found" });
  const none = await e.call("GET", at, e.k.alice);
  assert.equal(none.status, 400);
  assert.deepEqual(none.json, { error: "path is required" });
  assert.equal((await e.call("GET", `${at}?path=`, e.k.alice)).status, 400);
  writeFileSync(path.join(e.p.sessionDir("p1", aid), "big.png"), Buffer.concat([PNG, Buffer.alloc(8 * 1024 * 1024)]));
  const big = await e.call("GET", `${at}?path=big.png`, e.k.alice);
  assert.equal(big.status, 413);
  assert.deepEqual(big.json, { error: "image is larger than 8 MB" });
});
