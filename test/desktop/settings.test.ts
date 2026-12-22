import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { parseEnv } from "node:util";
// @ts-expect-error plain JS modules without type declarations
import { defaultDataDir, gatewayUrl, ownedSettings, removeKeys, setKeys } from "../../desktop/lib/settings.mjs";

test("setKeys: 있는 키는 값만 바꾸고 다른 줄은 그대로", () => {
  const text = "# 주석\nA=1\nGATEWAY_PORT=8080 \nB = keep\n\n";
  assert.equal(setKeys(text, { GATEWAY_PORT: "47080" }), "# 주석\nA=1\nGATEWAY_PORT='47080'\nB = keep\n\n");
});

test("setKeys: 키가 없으면 끝에 줄을 더하고, 주석 처리된 줄만 있으면 주석은 두고 새 줄을 더함", () => {
  assert.equal(setKeys("A=1\n", { B: "2" }), "A=1\nB='2'\n");
  assert.equal(setKeys("A=1", { B: "2" }), "A=1\nB='2'\n");
  assert.equal(setKeys("", { B: "2" }), "B='2'\n");
  assert.equal(setKeys("# LISTEN_HOST=\nA=1\n", { LISTEN_HOST: "127.0.0.1" }), "# LISTEN_HOST=\nA=1\nLISTEN_HOST='127.0.0.1'\n");
});

test("setKeys: 같은 키의 줄이 둘이면 모두 바꿈(뒤 줄이 이기므로)", () => {
  assert.equal(setKeys("A=1\nA=2\n", { A: "3" }), "A='3'\nA='3'\n");
});

test("setKeys: 두 번 해도 같고, 값의 $는 그대로 들어감", () => {
  const once = setKeys("A=1\n", { A: "x$&y", B: "2" });
  assert.equal(once, "A='x$&y'\nB='2'\n");
  assert.equal(setKeys(once, { A: "x$&y", B: "2" }), once);
});

test("setKeys: CRLF 파일은 줄 끝을 지키고 새 줄도 CRLF", () => {
  assert.equal(setKeys("A=1\r\nB=2\r\n", { A: "9", C: "3" }), "A='9'\r\nB=2\r\nC='3'\r\n");
});

test("setKeys: BOM은 실행기처럼 떼고, 첫 줄의 키도 바꿈", () => {
  assert.equal(setKeys("\uFEFFA=1\nB=2\n", { A: "9" }), "A='9'\nB=2\n");
});

test("setKeys: 실행기가 읽는 parseEnv로 되읽으면 쓴 값 그대로(#, 빈칸, =, 따옴표, $, 역슬래시, 한글)", () => {
  const bs = "\\";
  const values = ["C:/Users/C#dev/x", "C:/Users/a b/d#ta 한글/nfs", "a=b", "it's", 'say "hi"', "$HOME", `C:${bs}x${bs}y`, `x${bs}ny`, "`tick`", " lead", "trail ", "", "a'b`c#d", `a'b\`c${bs}d`, "http://127.0.0.1:47080"];
  const keys = Object.fromEntries(values.map((v, i) => [`K${i}`, v]));
  const text = setKeys("# 주석\nK0=old\nOTHER=1\n", keys);
  assert.deepEqual(parseEnv(text), { ...keys, OTHER: "1" });
  assert.deepEqual(parseEnv(setKeys(text, keys)), { ...keys, OTHER: "1" });
});

test("setKeys: 어느 따옴표로도 되읽히지 않는 값(세 따옴표가 다 있음, 줄바꿈)은 쓰지 않고 키와 값을 밝혀 멈춤", () => {
  assert.throws(() => setKeys("", { NFS_ROOT: "C:/a'b`c\"d#/nfs" }), { message: "cowork.env에 NFS_ROOT 값을 쓸 수 없습니다: C:/a'b`c\"d#/nfs" });
  assert.throws(() => setKeys("", { A: "a\nb" }), /A 값을 쓸 수 없습니다/);
  assert.throws(() => setKeys("", { A: "a'b`c\\nd" }), /A 값을 쓸 수 없습니다/); // "..." would turn the backslash-n into a newline
});

test("앱이 정하는 값: 모든 경로는 데이터 폴더 아래 절대 경로이고 PUBLIC_URL은 창이 여는 주소와 같음", () => {
  const data = path.resolve("C:/Users/x/AppData/Local/MagentaCowork");
  const s = ownedSettings(data, 47080, 47081);
  for (const key of ["NFS_ROOT", "LOG_ROOT", "RUN_LOG_DIR", "LOCAL_RUN_DIR", "WIKI_RUN_DIR"]) {
    assert.ok(path.isAbsolute(s[key]!), key);
    assert.ok(!path.relative(data, s[key]!).startsWith(".."), key);
  }
  assert.equal(s.PUBLIC_URL, gatewayUrl(47080));
  assert.equal(s.PUBLIC_URL, "http://127.0.0.1:47080");
  assert.deepEqual([s.GATEWAY_PORT, s.AGENT_PORT, s.LISTEN_HOST, s.ALLOW_FREE_PROFILES, s.ALLOW_ORCHESTRATION], ["47080", "47081", "127.0.0.1", "1", "1"]);
  assert.equal(s.LIBRARY_ANY_SOURCE, "true");
  assert.equal(s.CODE_LOCAL_REPOS, "true");
  assert.equal(Object.keys(s).length, 13);
});

test("removeKeys: 그 키의 살아 있는 줄만 지우고 주석과 다른 줄은 그대로", () => {
  assert.equal(removeKeys("A=1\n# WEB_DIR=x\nWEB_DIR='c:/a'\nB=2\n", ["WEB_DIR"]), "A=1\n# WEB_DIR=x\nB=2\n");
  assert.equal(removeKeys("A=1\nB=2\n", ["WEB_DIR"]), "A=1\nB=2\n");
  assert.equal(removeKeys("WEB_DIR=a\r\nB=2\r\n", ["WEB_DIR"]), "B=2\r\n");
  assert.equal(removeKeys("WEB_DIR=a\nWEB_DIR_X=1\n", ["WEB_DIR"]), "WEB_DIR_X=1\n");
});

test("ownedSettings: 앱 화면 폴더가 없으면 열세 개 그대로, 있으면 WEB_DIR을 절대 경로(/ 구분)로 더함", () => {
  const data = path.resolve("C:/x/data");
  assert.equal(Object.keys(ownedSettings(data, 1, 2)).length, 13);
  assert.ok(!("WEB_DIR" in ownedSettings(data, 1, 2)));
  const web = path.resolve("x", "app-web");
  const s = ownedSettings(data, 1, 2, web);
  assert.equal(s.WEB_DIR, web.replaceAll("\\", "/"));
  assert.ok(!s.WEB_DIR.includes("\\"));
  assert.equal(Object.keys(s).length, 14);
});

test("removeKeys: 앞 공백, export, = 둘레 공백 형태도 parseEnv가 그 키로 읽으므로 지움", () => {
  for (const l of ["  WEB_DIR=a", "\tWEB_DIR=a", "export WEB_DIR=a", "export   WEB_DIR = a", "WEB_DIR = a", "WEB_DIR =a", "  export WEB_DIR= 'a'"]) {
    assert.equal(parseEnv(l).WEB_DIR !== undefined, true, l);
    assert.equal(removeKeys(`A=1\n${l}\nB=2\n`, ["WEB_DIR"]), "A=1\nB=2\n", l);
  }
  const keep = "# WEB_DIR=a\n  # WEB_DIR=a\nWEB_DIR_X=1\nexport WEB_DIR_X=1\nXWEB_DIR=1\n";
  assert.equal(removeKeys(keep, ["WEB_DIR"]), keep);
});

test("defaultDataDir: Windows는 LOCALAPPDATA, Linux는 XDG_DATA_HOME(절대 경로일 때만), 없으면 ~/.local/share", () => {
  const home = path.resolve("/home/me"), xdg = path.resolve("/data/me");
  assert.equal(defaultDataDir({ platform: "win32", env: { LOCALAPPDATA: "L", XDG_DATA_HOME: xdg }, home }), path.join("L", "MagentaCowork"));
  assert.equal(defaultDataDir({ platform: "win32", env: {}, home }), path.join(home, "MagentaCowork"));
  assert.equal(defaultDataDir({ platform: "linux", env: { XDG_DATA_HOME: xdg }, home }), path.join(xdg, "MagentaCowork"));
  for (const v of [undefined, "", "relative"]) assert.equal(defaultDataDir({ platform: "linux", env: { XDG_DATA_HOME: v }, home }), path.join(home, ".local", "share", "MagentaCowork"));
});
