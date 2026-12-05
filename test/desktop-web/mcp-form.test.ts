import assert from "node:assert/strict";
import { test } from "node:test";
import { assignChanges, bodyOf, formOf, serverPart, type McpProfile, type StoredMcp } from "../../desktop/web/src/admin/mcp-form.ts";

const profiles: McpProfile[] = [{ name: "a", pi15: true, container: false, servers: ["docs", "x"] }, { name: "b", pi15: true, container: false, servers: [] }, { name: "c", pi15: true, container: false, servers: ["docs"] }];
const cmd: StoredMcp = { name: "files", kind: "command", command: "node", args: ["s.js", "--root"], envNames: ["KEY"], description: "", exposure: "direct", hiddenTools: [], timeoutSec: 30, updatedAt: "", usedBy: [] };

test("assignChanges: 체크가 바뀐 프로파일만, 그 프로파일의 전체 선택으로", () => {
  assert.deepEqual(assignChanges(profiles, "docs", ["a", "b"]), [{ profile: "b", servers: ["docs"] }, { profile: "c", servers: [] }]);
  assert.deepEqual(assignChanges(profiles, "docs", ["a", "c"]), []);
});

test("bodyOf: 원격은 url·토큰, 명령은 command·args(줄마다)·env(이름 없는 줄 제외)·password; 종류가 다른 칸은 보내지 않음", () => {
  const f = formOf(null, profiles);
  assert.deepEqual(bodyOf({ ...f, url: " http://h/mcp ", token: "t" }, null), { url: "http://h/mcp", tokenHeader: "Authorization", token: "t", description: "", exposure: "direct", hiddenTools: [] });
  const c = formOf(cmd, profiles);
  assert.deepEqual([c.args, c.env, c.timeoutSec], ["s.js\n--root", [{ k: "KEY", v: "" }], "30"]);
  assert.deepEqual(bodyOf({ ...c, args: "s.js\r\n\n  --x ", env: [{ k: "KEY", v: "" }, { k: " ", v: "lost" }, { k: "NEW", v: "v" }], password: "pw", timeoutSec: "" }, cmd),
    { command: "node", args: ["s.js", "--x"], env: { KEY: "", NEW: "v" }, password: "pw", description: "", exposure: "direct", hiddenTools: [], timeoutSec: null });
});

test("serverPart: 배정과 비밀번호만 바뀌면 서버는 그대로", () => {
  const f = formOf(cmd, profiles);
  assert.equal(serverPart({ ...f, profiles: ["a"], password: "pw" }), serverPart(f));
  assert.notEqual(serverPart({ ...f, command: "python" }), serverPart(f));
});
