import assert from "node:assert/strict";
import http from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { buildGateway } from "../../src/gateway/http.ts";
import { KeyStore } from "../../src/gateway/keys.ts";
import { UserStore } from "../../src/gateway/users.ts";
import { paths } from "../../src/shared/paths.ts";

const root = mkdtempSync(path.join(tmpdir(), "static-test-"));
const webDir = path.join(root, "web");
mkdirSync(path.join(webDir, "assets"), { recursive: true });
writeFileSync(path.join(webDir, "index.html"), "<html>INDEX</html>");
writeFileSync(path.join(webDir, "assets", "a.js"), "console.log(1)");
writeFileSync(path.join(webDir, ".env"), "DOTSECRET");
mkdirSync(path.join(webDir, ".git"));
writeFileSync(path.join(webDir, ".git", "config"), "DOTSECRET");
writeFileSync(path.join(root, "secret.txt"), "SECRET");
const p = paths(path.join(root, "nfs"), path.join(root, "logs"));
const mk = async (withWeb: boolean) => {
  const gw = buildGateway({ nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), internalToken: "t", keys: new KeyStore(path.join(p.authDir, "keys.json")), users: new UserStore(path.join(p.authDir, "users.json"), []), ...(withWeb ? { webDir } : {}) });
  await gw.listen({ port: 0, host: "127.0.0.1" });
  closers.push(() => gw.close());
  const port = (gw.server.address() as net.AddressInfo).port;
  return (url: string, headers: Record<string, string> = {}, method = "GET") => new Promise<{ status: number; type: string; text: string; csp: string }>((res, rej) => {
    const r = http.request({ host: "127.0.0.1", port, method, path: url, headers }, (m) => {
      let t = ""; m.setEncoding("utf8"); m.on("data", (c) => (t += c));
      m.on("end", () => res({ status: m.statusCode!, type: String(m.headers["content-type"] ?? ""), csp: String(m.headers["content-security-policy"] ?? ""), text: t }));
    });
    r.on("error", rej); r.end();
  });
};
const closers: (() => Promise<unknown>)[] = [];
after(async () => { for (const c of closers) await c().catch(() => {}); rmSync(root, { recursive: true, force: true }); });
const HTML = { accept: "text/html,application/xhtml+xml" };

test("serves index, assets, SPA fallback", async () => {
  const get = await mk(true);
  const a = await get("/"); assert.equal(a.status, 200); assert.match(a.text, /INDEX/);
  const b = await get("/assets/a.js"); assert.equal(b.status, 200); assert.match(b.text, /console/);
  const c = await get("/sessions/x", HTML); assert.equal(c.status, 200); assert.match(c.text, /INDEX/);
});
test("static files and SPA fallback carry the CSP", async () => {
  const get = await mk(true);
  for (const r of [await get("/"), await get("/assets/a.js"), await get("/sessions/x", HTML)]) {
    assert.match(r.csp, /^default-src 'self'; img-src 'self' data:;/);
    assert.match(r.csp, /frame-ancestors 'none'/);
  }
});
test("api paths and non-html requests keep JSON 404/401", async () => {
  const get = await mk(true);
  for (const [url, h] of [["/v1/nope", HTML], ["/auth/nope", HTML], ["/sessions/x", {}], ["/missing.js", { accept: "*/*" }]] as const) {
    const r = await get(url, h);
    assert.ok(!r.text.includes("INDEX"), url);
    assert.ok([401, 404].includes(r.status), `${url} ${r.status}`);
    assert.match(r.type, /^application[/]json/, url);
  }
  const a = await get("/auth/nope", HTML), b = await (await mk(false))("/auth/nope", HTML);
  assert.equal(a.text, b.text); // same body as without webDir
  assert.equal((await get("/sessions/x", HTML, "POST")).text.includes("INDEX"), false);
});
test("path traversal exposes nothing", async () => {
  const get = await mk(true);
  for (const url of ["/../secret.txt", "/%2e%2e/secret.txt", "/..%2fsecret.txt", "/assets/../../secret.txt"]) {
    const r = await get(url);
    assert.ok(!r.text.includes("SECRET"), url);
    assert.equal(r.status, 403, url); // @fastify/static refuses ".." outright
    assert.deepEqual(JSON.parse(r.text), { error: "Forbidden" }, url);
  }
});
test("without webDir nothing is served", async () => {
  const get = await mk(false);
  const r = await get("/", HTML); assert.equal(r.status, 404); assert.ok(!r.text.includes("INDEX"));
});
test("dotfiles are not served", async () => {
  const get = await mk(true);
  for (const url of ["/.env", "/.git/config"]) {
    const r = await get(url);
    assert.ok(!r.text.includes("DOTSECRET"), url);
  }
});
