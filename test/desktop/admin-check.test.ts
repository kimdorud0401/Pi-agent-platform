import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
// @ts-expect-error plain JS modules without type declarations
import { isAdmin } from "../../desktop/lib/admin-check.mjs";

test("관리자 확인: 창의 쿠키로 /auth/me를 묻고 admin이 true일 때만 예", async () => {
  const seen: (string | undefined)[] = [];
  const server = http.createServer((req, res) => {
    seen.push(req.headers.cookie);
    if (req.url !== "/auth/me") { res.statusCode = 404; return res.end(); }
    const who = /session=(\w+)/.exec(req.headers.cookie ?? "")?.[1];
    if (who === "broken") return res.end("{");
    if (!who) { res.statusCode = 401; return res.end('{"error":"unauthorized"}'); }
    res.end(JSON.stringify({ subject: who, admin: who === "admin" ? true : who === "text" ? "true" : false }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    assert.equal(await isAdmin(url, [{ name: "theme", value: "x" }, { name: "session", value: "admin" }]), true);
    assert.equal(seen[0], "theme=x; session=admin");
    for (const v of ["user", "text", "broken"]) assert.equal(await isAdmin(url, [{ name: "session", value: v }]), false, v);
    assert.equal(await isAdmin(url, []), false);
  } finally { await new Promise((r) => server.close(r)); }
  assert.equal(await isAdmin(url, [{ name: "session", value: "admin" }]), false); // gateway gone
});
