import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { test } from "node:test";
import { SETTINGS } from "../../src/shared/settings-table.ts";
import { dirs, mkEnv, sleep } from "./env.ts";

const SECRETS = ["COOKIE_SECRET=cookie-SECRET-value-0123456789", "INTERNAL_TOKEN=internal-SECRET-abc", "BRIDGE_KEY=bridge-SECRET-xyz"];
const FILE = ["# keep this comment", "MAX_ACTIVE=50", "DRAIN_SEC=10", "ALLOW_FREE_PROFILES=1", "#SESSION_HOURS=3", ...SECRETS, ""].join("\n");
const sha = (f: string) => createHash("sha256").update(readFileSync(f)).digest("hex");

async function mk(text = FILE) {
  const dir = mkdtempSync(path.join(tmpdir(), "settings-test-"));
  dirs.push(dir);
  const file = path.join(dir, "single-node.env");
  writeFileSync(file, text);
  const calls = { restart: 0 };
  const e = await mkEnv({ gw: { settings: { file, hash: sha(file), restart: () => { calls.restart++; } } } });
  const get = async () => (await e.call("GET", "/v1/admin/settings", e.k.admin)).json;
  const put = (values: Record<string, string | null>, key = e.k.admin) => e.call("PUT", "/v1/admin/settings", key, { values });
  return { e, file, calls, get, put };
}
const item = (view: any, key: string) => view.groups.flatMap((g: any) => g.items).find((i: any) => i.key === key);

test("설정: 관리됨이 아니면 GET은 managed false, PUT과 restart는 409", async () => {
  const e = await mkEnv();
  const g = await e.call("GET", "/v1/admin/settings", e.k.admin);
  assert.equal(g.status, 200);
  assert.deepEqual(g.json, { managed: false, restartNeeded: false, drains: process.platform !== "win32", groups: [] });
  const p = await e.call("PUT", "/v1/admin/settings", e.k.admin, { values: { MAX_ACTIVE: "80" } });
  assert.equal(p.status, 409);
  assert.equal(p.json.error, "settings are not managed here");
  assert.equal((await e.call("POST", "/v1/admin/settings/restart", e.k.admin)).status, 409);
});

test("설정: GET은 묶음 9개, 비밀 항목은 값이 없고 set만", async () => {
  const { get } = await mk();
  const r = await get();
  assert.equal(r.managed, true);
  assert.equal(r.groups.length, 9);
  assert.equal(r.groups.flatMap((g: any) => g.items).length, SETTINGS.length);
  assert.equal(item(r, "MAX_ACTIVE").value, "50");
  assert.equal(item(r, "ALLOW_FREE_PROFILES").value, "1"); // file-only: shown, not editable
  assert.equal(item(r, "SESSION_HOURS").value, undefined); // only commented out
  assert.deepEqual([item(r, "COOKIE_SECRET").set, item(r, "BRIDGE_SEND_TOKEN").set], [true, false]);
  assert.equal("value" in item(r, "COOKIE_SECRET"), false);
  const text = JSON.stringify(r);
  for (const s of SECRETS) assert.ok(!text.includes(s.split("=")[1]!), s);
});

test("설정: PUT은 그 줄만 바꾸고 주석을 유지, null은 줄을 지움", async () => {
  const { file, get, put } = await mk();
  const r = await put({ MAX_ACTIVE: "80", DRAIN_SEC: null, SESSION_HOURS: "4.5" });
  assert.equal(r.status, 200);
  assert.equal(readFileSync(file, "utf8"), ["# keep this comment", "MAX_ACTIVE=80", "ALLOW_FREE_PROFILES=1", "#SESSION_HOURS=3", ...SECRETS, "SESSION_HOURS=4.5", ""].join("\n"));
  assert.equal(item(r.json, "MAX_ACTIVE").value, "80");
  assert.equal(item(await get(), "DRAIN_SEC").value, undefined);
  assert.equal(readdirSync(path.dirname(file)).filter((n) => n !== "single-node.env").length, 0, "no lock or temp file left");
});

test("설정: 파일 전용·비밀·없는 키는 400이고 파일이 그대로", async () => {
  const { file, put } = await mk();
  for (const key of ["ALLOW_FREE_PROFILES", "COOKIE_SECRET", "NOPE", "toString"]) {
    const r = await put({ MAX_ACTIVE: "80", [key]: "1" });
    assert.equal(r.status, 400, key);
    assert.equal(r.json.error, `${key}: 화면에서 바꿀 수 없는 항목입니다`);
    assert.equal(readFileSync(file, "utf8"), FILE, key);
  }
  assert.equal((await put({ COOKIE_SECRET: null })).status, 400); // deleting counts as changing
  assert.equal(readFileSync(file, "utf8"), FILE);
});

test("설정: 틀린 값이 하나라도 있으면 전체 거절", async () => {
  const { file, put } = await mk();
  const r = await put({ MAX_ACTIVE: "80", DRAIN_SEC: "9999" });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /^DRAIN_SEC: /);
  assert.equal(readFileSync(file, "utf8"), FILE);
  for (const bad of [{ MAX_ACTIVE: "" }, { MAX_ACTIVE: "8 0" }, { MAX_ACTIVE: "80\nCOOKIE_SECRET=x" }, { KEY_LOGIN: "yes" }] as Record<string, string>[]) assert.equal((await put(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await put({ MAX_ACTIVE: "x".repeat(201) })).status, 400);
  assert.equal((await put({})).status, 400);
  assert.equal(readFileSync(file, "utf8"), FILE);
});

test("설정: 파일에 범위 밖의 값이 있어도 다른 키 저장은 되고 그 항목에 invalid", async () => {
  const { file, get, put } = await mk(FILE + "SESSION_RETENTION_DAYS=0\n");
  assert.match(item(await get(), "SESSION_RETENTION_DAYS").invalid, /1~3650/);
  assert.equal(item(await get(), "MAX_ACTIVE").invalid, undefined);
  const r = await put({ MAX_ACTIVE: "60" });
  assert.equal(r.status, 200);
  assert.match(readFileSync(file, "utf8"), /^MAX_ACTIVE=60$/m);
  assert.match(item(r.json, "SESSION_RETENTION_DAYS").invalid, /1~3650/);
});

test("설정: 동시에 온 두 저장이 모두 남음", async () => {
  const { file, put } = await mk();
  const rs = await Promise.all([put({ MAX_ACTIVE: "61" }), put({ DRAIN_SEC: "11" }), put({ ORCH_MAX_PARALLEL: "5" })]);
  assert.deepEqual(rs.map((r) => r.status), [200, 200, 200]);
  const t = readFileSync(file, "utf8");
  assert.match(t, /^MAX_ACTIVE=61$/m);
  assert.match(t, /^DRAIN_SEC=11$/m);
  assert.match(t, /^ORCH_MAX_PARALLEL=5$/m);
});

test("설정: restartNeeded는 파일 해시가 시작 때와 다를 때만 true", async () => {
  const { file, get, put } = await mk();
  assert.equal((await get()).restartNeeded, false);
  await put({ MAX_ACTIVE: "80" });
  assert.equal((await get()).restartNeeded, true);
  await put({ MAX_ACTIVE: "50" }); // back to the bytes of the start
  assert.equal((await get()).restartNeeded, false);
  writeFileSync(file, FILE + "# by hand\n");
  assert.equal((await get()).restartNeeded, true);
});

test("설정: .rolledback이 있으면 rolledBack에 at과 rejected 경로", async () => {
  const { file, get } = await mk();
  assert.equal((await get()).rolledBack, undefined);
  writeFileSync(`${file}.rolledback`, JSON.stringify({ at: "2026-12-09T01:02:03.000Z" }));
  assert.deepEqual((await get()).rolledBack, { at: "2026-12-09T01:02:03.000Z", rejected: `${file}.rejected` });
  writeFileSync(`${file}.rolledback`, "not json");
  assert.equal((await get()).rolledBack, undefined);
});

test("설정: restart는 202를 보낸 뒤 restart()를 한 번 부름", async () => {
  const { calls, e } = await mk();
  const r = await e.call("POST", "/v1/admin/settings/restart", e.k.admin);
  assert.equal(r.status, 202);
  assert.deepEqual(r.json, { ok: true });
  for (let i = 0; i < 100 && calls.restart === 0; i++) await sleep(20);
  await sleep(100);
  assert.equal(calls.restart, 1);
});

test("설정: 감사 줄의 target에 전후 값, 비관리자는 403", async () => {
  const { e, file, put } = await mk();
  assert.equal((await put({ MAX_ACTIVE: "80", DRAIN_SEC: null, SESSION_HOURS: "4" })).status, 200);
  const line = (await e.auditLines()).find((l) => l.route === "/v1/admin/settings" && l.method === "PUT")!;
  assert.equal(line.event, "admin");
  assert.equal(line.target, "MAX_ACTIVE: 50 → 80, DRAIN_SEC: 10 → (기본값), SESSION_HOURS: (기본값) → 4");
  assert.ok(!JSON.stringify(await e.auditLines()).includes("SECRET"));
  const before = readFileSync(file, "utf8");
  for (const [m, u, b] of [["GET", "/v1/admin/settings"], ["PUT", "/v1/admin/settings", { values: { MAX_ACTIVE: "9" } }], ["POST", "/v1/admin/settings/restart"]] as const)
    assert.equal((await e.call(m, u, e.k.alice, b)).status, 403, `${m} ${u}`);
  assert.equal(readFileSync(file, "utf8"), before);
  assert.ok(!existsSync(`${file}.rolledback`));
});

test("설정: 저장이 다른 키의 값을 바꾸게 되면 409이고 파일이 그대로", async () => {
  // A quoted multi-line value holds a line that looks like MAX_ACTIVE=…: editing it would change CONTAINER_EXTRA_ARGS.
  const quoted = ["MAX_ACTIVE=50", 'CONTAINER_EXTRA_ARGS="a', "MAX_ACTIVE=1", 'b"', ...SECRETS, ""].join("\n");
  for (const text of [quoted, quoted.replace("MAX_ACTIVE=50\n", "")]) {
    const { file, put } = await mk(text);
    const before = readFileSync(file);
    for (const values of [{ MAX_ACTIVE: "60" }, { MAX_ACTIVE: null }]) {
      const r = await put(values);
      assert.equal(r.status, 409, JSON.stringify(values));
      assert.equal(r.json.error, "settings file cannot be edited safely here: edit it on the server");
      assert.ok(readFileSync(file).equals(before));
    }
  }
  // A CRLF file with a BOM (Notepad on Windows) still saves.
  const { file, put } = await mk("﻿" + FILE.replaceAll("\n", "\r\n"));
  assert.equal((await put({ MAX_ACTIVE: "60", DRAIN_SEC: null })).status, 200);
  assert.equal(readFileSync(file, "utf8"), "﻿" + FILE.replace("MAX_ACTIVE=50", "MAX_ACTIVE=60").replace("DRAIN_SEC=10\n", "").replaceAll("\n", "\r\n"));
});

test("설정: 키 이름이 64자를 넘으면 400이고 파일이 그대로", async () => {
  const { file, put } = await mk();
  const before = readFileSync(file, "utf8");
  assert.equal((await put({ ["K".repeat(65)]: "1" })).status, 400);
  assert.equal(readFileSync(file, "utf8"), before);
});

test("설정: 실행기와의 통로가 닫힌 뒤의 다시 시작 요청은 프로세스를 죽이지 않음", async () => {
  // The real requestRestart in a child whose IPC channel is already closed (the runner is gone but the gateway lives).
  const mod = pathToFileURL(path.resolve("src/gateway/settings.ts")).href;
  const code = `import { requestRestart } from ${JSON.stringify(mod)};
    process.disconnect(); requestRestart(); setTimeout(() => console.log("alive"), 300);`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "pipe", "ipc"] });
  let out = "", err = "";
  child.stdout!.on("data", (d) => { out += d; });
  child.stderr!.on("data", (d) => { err += d; });
  const [codeExit] = await once(child, "exit");
  assert.equal(codeExit, 0, err);
  assert.equal(out.trim(), "alive");
  assert.match(err, /restart request failed/);
});

const NOT_URL = "http:// 또는 https:// 주소여야 하고 사용자, 비밀번호, ?, #은 넣을 수 없습니다.";
const NOT_SAVABLE = "이 주소는 화면에서 저장할 수 없습니다(공백, 따옴표, IPv6 주소, 한글 도메인 등). 설정 파일에서 적습니다.";

test("설정: npm 레지스트리는 http(s) 주소만 저장되고 정리된 값이 파일과 감사 줄에 남음", async () => {
  const { e, file, get, put } = await mk();
  for (const [bad, why] of [["ftp://x/", NOT_URL], ["https://u:p@x/", NOT_URL], ["https://x/?a=1", NOT_URL], ["https://x/#f", NOT_URL], ["x", NOT_URL], ["https://x/a b", NOT_SAVABLE], ["http://[::1]:4873/", NOT_SAVABLE]] as const) {
    const r = await put({ EXTENSION_NPM_REGISTRY: bad });
    assert.equal(r.status, 400, bad);
    assert.equal(r.json.error, `EXTENSION_NPM_REGISTRY: ${why}`, bad);
    assert.equal(readFileSync(file, "utf8"), FILE, bad);
  }
  const r = await put({ EXTENSION_NPM_REGISTRY: "HTTPS://Registry.Example.COM/npm" });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(item(r.json, "EXTENSION_NPM_REGISTRY").kind, "edit");
  assert.equal(item(r.json, "EXTENSION_NPM_REGISTRY").value, "https://registry.example.com/npm/");
  assert.equal(item(await get(), "EXTENSION_NPM_REGISTRY").value, "https://registry.example.com/npm/");
  assert.match(readFileSync(file, "utf8"), /^EXTENSION_NPM_REGISTRY=https:\/\/registry\.example\.com\/npm\/$/m);
  const line = (await e.auditLines()).filter((l) => l.route === "/v1/admin/settings" && l.method === "PUT" && l.target)[0]!;
  assert.equal(line.target, "EXTENSION_NPM_REGISTRY: (기본값) → https://registry.example.com/npm/");
});

test("설정: 파일에 있는 IPv6 레지스트리는 관문이 받으므로 invalid가 아님, 200자가 넘으면 본문 검사가 400", async () => {
  const { get, put } = await mk(`${FILE}EXTENSION_NPM_REGISTRY=http://[::1]:4873/
`);
  const it = item(await get(), "EXTENSION_NPM_REGISTRY");
  assert.equal(it.value, "http://[::1]:4873/");
  assert.equal("invalid" in it, false);
  const r = await put({ EXTENSION_NPM_REGISTRY: `https://x/${"a".repeat(200)}` });
  assert.equal(r.status, 400);
  assert.equal(r.json.error, "body/values/EXTENSION_NPM_REGISTRY must NOT have more than 200 characters");
});
