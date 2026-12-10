import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { mkEnv } from "./env.ts";

const R = (name: string, url = `https://git.example.com/${name}.git`, branch = "main") => ({ name, url, branch });

test("code-repos: 파일이 없으면 빈 목록, PUT은 파일을 쓰고 GET과 같은 답, 살아 있는 서버의 code를 모은다", async () => {
  const e = await mkEnv({ maxActive: [5], agentCode: "registry" });
  const g = await e.call("GET", "/v1/admin/code-repos", e.k.admin);
  assert.equal(g.status, 200);
  assert.deepEqual(g.json, { source: "registry", file: e.p.codeReposFile, repos: [], local: false, error: null, servers: [{ id: e.agents[0]!.addr, code: "registry" }] });
  const repos = [R("app"), R("lib", "git@git.example.com:team/lib.git", "release/1.2")];
  const put = await e.call("PUT", "/v1/admin/code-repos", e.k.admin, { repos });
  assert.equal(put.status, 200);
  assert.deepEqual(put.json, { ...g.json, repos });
  assert.deepEqual(JSON.parse(readFileSync(e.p.codeReposFile, "utf8")), repos);
  assert.deepEqual((await e.call("GET", "/v1/admin/code-repos", e.k.admin)).json.repos, repos);
  assert.equal((await e.call("GET", "/v1/admin/code-repos", e.k.alice)).status, 403);
  assert.equal((await e.call("PUT", "/v1/admin/code-repos", e.k.alice, { repos })).status, 403);
});

test("code-repos: health에 code가 없는 옛 서버는 servers에 넣지 않는다", async () => {
  const e = await mkEnv({ maxActive: [5] });
  assert.deepEqual((await e.call("GET", "/v1/admin/code-repos", e.k.admin)).json.servers, []);
});

test("code-repos: 검사에 걸리면 422, 파일은 그대로이고 주소를 글에 싣지 않는다", async () => {
  const e = await mkEnv();
  assert.equal((await e.call("PUT", "/v1/admin/code-repos", e.k.admin, { repos: [R("ok")] })).status, 200);
  const before = readFileSync(e.p.codeReposFile, "utf8");
  const cases: [unknown[], RegExp][] = [
    [[R("a", "ext::sh -c touch% /tmp/pwned")], /^code-repos\.json: item 0: url must be/],
    [[R("a"), R("b", "file:///srv/secret-repo")], /^code-repos\.json: item 1: url must be/],
    [[R("a", "C:/repos/secret-a")], /^code-repos\.json: item 0: url must be https:\/\/, http:\/\/, ssh:\/\/ or user@host:path$/],
    [[R("a", "https://user:tok-secret@host/x.git")], /^code-repos\.json: item 0: url must not contain credentials$/],
    [[R("a", undefined, "-x")], /^code-repos\.json: item 0: branch/],
    [[R("a"), R("a")], /^code-repos\.json: duplicate name "a"$/],
    [[{ name: "../x", url: "https://h/x", branch: "m" }], /^code-repos\.json: item 0:/],
    [[R("a", "ssh://[-oProxyCommand=x]/p")], /^code-repos\.json: item 0: url must be/],
    [[R("a", "ssh://user%3Asecret@h/x")], /^code-repos\.json: item 0: url must be/],
    [[R("a", "https://h/x?secret=1")], /^code-repos\.json: item 0: url must not contain \? or #$/],
    [[R("a", undefined, "a..b")], /^code-repos\.json: item 0: branch must be a valid git branch name/],
    [[R("a", `https://h/${"😀".repeat(1500)}`)], /^code-repos\.json: item 0: url is longer than 2000 characters$/], // the schema counts code points
    [[{ name: "a", url: "https://h/x" }],/^code-repos\.json: item 0: branch must be a non-empty string$/],
  ];
  for (const [repos, msg] of cases) {
    const r = await e.call("PUT", "/v1/admin/code-repos", e.k.admin, { repos });
    assert.equal(r.status, 422, JSON.stringify(repos).slice(0, 80));
    assert.match(r.json.error, msg);
    for (const s of ["pwned", "secret", "tok-"]) assert.ok(!r.text.includes(s), r.text);
  }
  assert.equal(readFileSync(e.p.codeReposFile, "utf8"), before);
});

test("code-repos: 개수와 칸 길이는 본문 검사에서 400, 긴 주소가 정규식에 닿지 않는다", async () => {
  const e = await mkEnv();
  const cases: unknown[][] = [
    Array.from({ length: 51 }, (_, i) => R(`r${i}`)),
    [R("a", `x://${":".repeat(40_000)}`)],
    [R("a", `https://h/${"a".repeat(1991)}`)],
    [R("a", undefined, "b".repeat(201))],
    [R("a".repeat(65))],
    [1],
  ];
  for (const repos of cases) assert.equal((await e.call("PUT", "/v1/admin/code-repos", e.k.admin, { repos })).status, 400, JSON.stringify(repos).slice(0, 80));
  assert.equal((await e.call("PUT", "/v1/admin/code-repos", e.k.admin, { repos: Array.from({ length: 50 }, (_, i) => R(`r${i}`, `https://h/${"a".repeat(1990)}`)) })).status, 200);
});

test("code-repos: CODE_LOCAL_REPOS면 절대 경로 폴더를 받고, file://은 그래도 받지 않는다", async () => {
  const e = await mkEnv({ gw: { codeLocalRepos: true } });
  assert.equal((await e.call("GET", "/v1/admin/code-repos", e.k.admin)).json.local, true);
  assert.equal((await e.call("PUT", "/v1/admin/code-repos", e.k.admin, { repos: [R("a", "C:/repos/a"), R("b", "/srv/b")] })).status, 200);
  for (const u of ["file:///srv/a", "/\\srv\\a", "//./C:/a"]) {
    const r = await e.call("PUT", "/v1/admin/code-repos", e.k.admin, { repos: [R("a", u)] });
    assert.equal(r.status, 422, u);
    assert.match(r.json.error, /or an absolute folder path$/);
  }
});

test("code-repos: 관문에 CODE_REPOS_FILE이 있으면 그 파일을 읽어 보여 주고, PUT은 409", async () => {
  const e = await mkEnv({ gw: {} });
  const own = path.join(e.root, "repos.json");
  writeFileSync(own, JSON.stringify([R("hand")]));
  const f = await mkEnv({ gw: { codeReposFile: own } });
  const g = await f.call("GET", "/v1/admin/code-repos", f.k.admin);
  assert.deepEqual([g.json.source, g.json.file, g.json.repos, g.json.error], ["file", own, [R("hand")], null]);
  const put = await f.call("PUT", "/v1/admin/code-repos", f.k.admin, { repos: [] });
  assert.equal(put.status, 409);
  assert.equal(put.json.error, "code repositories are managed by CODE_REPOS_FILE on this server");
  writeFileSync(own, "{not json");
  assert.deepEqual([(await f.call("GET", "/v1/admin/code-repos", f.k.admin)).json.repos, (await f.call("GET", "/v1/admin/code-repos", f.k.admin)).json.error], [[], "CODE_REPOS_FILE: not valid JSON"]);
  const gone = await mkEnv({ gw: { codeReposFile: path.join(e.root, "missing-dir", "x.json") } });
  const m = (await gone.call("GET", "/v1/admin/code-repos", gone.k.admin)).json;
  assert.deepEqual([m.repos, m.error], [[], "CODE_REPOS_FILE: unreadable"]);
});

test("code-repos: 등록부가 깨져 있으면 빈 목록과 error, 저장하면 새 내용으로 바뀐다", async () => {
  const e = await mkEnv();
  mkdirSync(path.dirname(e.p.codeReposFile), { recursive: true });
  writeFileSync(e.p.codeReposFile, "[1]");
  const g = (await e.call("GET", "/v1/admin/code-repos", e.k.admin)).json;
  assert.deepEqual([g.repos, g.error], [[], "code-repos.json: item 0 must be an object"]);
  assert.equal((await e.call("PUT", "/v1/admin/code-repos", e.k.admin, { repos: [R("a")] })).json.error, null);
});

test("code-repos: 감사 기록에는 저장소 이름 목록만, 주소는 없다", async () => {
  const e = await mkEnv();
  assert.equal((await e.call("PUT", "/v1/admin/code-repos", e.k.admin, { repos: [R("one", "https://internal-host.corp/one.git"), R("two")] })).status, 200);
  assert.equal((await e.call("PUT", "/v1/admin/code-repos", e.k.admin, { repos: [R("x", "ext::evil-cmd")] })).status, 422);
  const lines = (await e.auditLines()).filter((l: any) => l.route === "/v1/admin/code-repos");
  assert.deepEqual(lines.map((l: any) => [l.event, l.method, l.status, l.target]), [["admin", "PUT", 200, "one,two"], ["admin", "PUT", 422, undefined]]);
  const text = JSON.stringify(lines);
  assert.ok(!text.includes("internal-host") && !text.includes("evil"));
});

test("code-repos: 등록부 폴더에 쓸 수 없으면 500 code repository registry is not writable(경로 없음)", async () => {
  const e = await mkEnv();
  // A plain file where registry/ should be: the write fails on every platform (chmod cannot deny a folder on Windows).
  mkdirSync(path.dirname(path.dirname(e.p.codeReposFile)), { recursive: true });
  writeFileSync(path.dirname(e.p.codeReposFile), "not a folder");
  const r = await e.call("PUT", "/v1/admin/code-repos", e.k.admin, { repos: [R("a")] });
  assert.equal(r.status, 500);
  assert.equal(r.json.error, "code repository registry is not writable");
  assert.ok(!r.text.includes(e.root));
});
