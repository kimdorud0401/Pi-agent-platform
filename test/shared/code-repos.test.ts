import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkManagedRepo, parseCodeRepos, validBranch } from "../../src/shared/code-repos.ts";
import { readRegistry } from "../../src/shared/json-file.ts";

const ok = (url: string, local = false, branch = "main") => checkManagedRepo({ name: "r", url, branch }, { local }) === null;

test("checkManagedRepo: 원격 주소만 받고, 호스트는 -로 시작하지 않는다", () => {
  for (const u of ["https://git.example.com/a.git", "http://h:8080/a", "ssh://git@h:22/a.git", "ssh://h/a", "git@github.com:team/a.git", "u.name@h-1.corp:a/b"]) assert.ok(ok(u), u);
  for (const u of ["ext::sh -c x", "git://h/a", "file:///srv/a", "a/b", "./a", "-oProxyCommand=x", "ssh://-oProxyCommand=x/a", "ssh://git@-x/a", "ssh://-x@h/a", "https://-h/a",
    "https://", "git@-h:a", "-u@h:a", "u@h:", "h:a", "C:/repos/a", "/srv/a", "https://h/a b", "https://h/a\n", "HTTPS://h/a", "Ssh://h/a"]) assert.ok(!ok(u), u); // credentials are parseCodeRepos's check
});

test("checkManagedRepo: local이면 절대 경로 폴더도 받는다(file://은 아님)", () => {
  for (const u of ["C:/repos/a", "c:\\repos\\내 저장소", "/srv/a"]) assert.ok(ok(u, true), u);
  for (const u of ["file:///srv/a", "repos/a", "\\\\srv\\a", "//srv/a", "/srv/a\u0000"]) assert.ok(!ok(u, true), u);
});

test("checkManagedRepo: 길이와 브랜치 규칙, 까닭에 주소를 싣지 않는다", () => {
  assert.ok(ok(`https://h/${"a".repeat(1990)}`));
  assert.equal(checkManagedRepo({ name: "r", url: `https://h/${"a".repeat(2000)}`, branch: "m" }, { local: false }), "url is longer than 2000 characters");
  assert.ok(ok("https://h/a", false, "release/1.2_x-y"));
  for (const b of ["-x", "a b", "a~1", "b".repeat(201), "a:b"]) assert.ok(!ok("https://h/a", false, b), b);
  const why = checkManagedRepo({ name: "r", url: "ext::secret-cmd", branch: "m" }, { local: true })!;
  assert.equal(why, "url must be https://, http://, ssh://, user@host:path or an absolute folder path");
  assert.ok(!why.includes("secret"));
});

test("checkManagedRepo: local이어도 UNC·장치 경로는 어느 철자로도 받지 않는다", () => {
  for (const u of ["/\\srv\\a", "\\/srv\\a", "\\\\?\\C:\\a", "//?/C:/a", "//./C:/a", "/\\?\\C:\\a", "\\\\.\\C:\\a", "\\\\srv/a"]) assert.ok(!ok(u, true), u);
  // every accepted local form stays a plain path after Windows normalizes it
  for (const u of ["C:/repos/a", "c:\\repos\\a", "/srv/a", "/srv\\a", "C:\\\\srv\\a"]) {
    assert.ok(ok(u, true), u);
    assert.ok(!/^[\\/]{2}/.test(path.win32.normalize(u)), u);
  }
});

test("checkManagedRepo: 호스트는 - [ %로 시작하지 않고, 사용자 부분은 A-Za-z0-9._-만", () => {
  for (const u of ["ssh://[-oProxyCommand=x]/p", "a@[-oX]:p", "ssh://%2DoX/p", "https://[::1]/a", "https://%2Dh/a", "ssh://git@[h]/a", "git@%2Dh:a"]) assert.ok(!ok(u), u);
  for (const u of ["ssh://user%3Apass@h/x", "u%3Ap@h:a", "ssh://u!x@h/a", "https://u@h/a", "ssh://-u@h/a"]) assert.ok(!ok(u), u);
  for (const u of ["ssh://git@h:22/a.git", "ssh://u.name_1-x@h/a", "u.name@h-1.corp:a/b"]) assert.ok(ok(u), u);
});

test("checkManagedRepo: ?와 #은 원격 주소에만 받지 않고, 로컬 폴더에는 받는다", () => {
  for (const local of [false, true]) for (const u of ["https://h/a?x=1", "https://h/a#x", "git@h:a?b", "ssh://h/a#b"]) assert.equal(checkManagedRepo({ name: "r", url: u, branch: "m" }, { local }), "url must not contain ? or #", u);
  for (const u of ["C:/Users/me/C#/repo", "C:/repos/C#", "/srv/a?b#c"]) assert.ok(ok(u, true), u);
  assert.ok(!ok("C:/repos/C#"));
});

test("checkManagedRepo: 로컬 폴더는 드라이브 뒤에 :가 없고 C://로 시작하지 않는다(git이 원격 주소로 읽는다)", () => {
  for (const u of ["C:/a:b", "C:/x::y", "C://h/s", "c://h/s", "/srv/a:b", "C:\\a:b"]) assert.ok(!ok(u, true), u);
  for (const u of ["C:\\\\srv\\a", "C:/\\a", "D:\\a\\b"]) assert.ok(ok(u, true), u);
});

test("checkManagedRepo: 호스트는 허용 문자만(%·셸 문자·대문자 스킴은 안 됨), 포트는 숫자", () => {
  for (const u of ["ssh://h%20-oProxyCommand=x/p", "ssh://h`calc`/x", "ssh://h$(calc)/x", "ssh://h;calc/x", "git@h;calc:p", "ssh://h%0a-oX/p", "ssh://u%3Ap%40h/x",
    "https://h:x/a", "https://h:/a", "ssh://h|x/a", "git@h:", "git@h%:a", "https://h&x/a", "HTTP://h/a"]) assert.ok(!ok(u), u);
  for (const u of ["https://h.example.com:8443/a/b.git", "ssh://git@h.corp:2222/t/a.git", "ssh://h/a", "git@h_1.corp:t/a.git", "https://h/a%20b/$x"]) assert.ok(ok(u), u);
});

test("checkManagedRepo: 브랜치는 PR 대상 브랜치와 같은 이름 규칙", () => {
  for (const b of ["a..b", "a//b", "x.lock", "a/", "a.", "/a", "-a"]) assert.ok(!ok("https://h/a", false, b), b);
  for (const b of ["main", "release/1.2_x-y", "a.b/c"]) assert.ok(ok("https://h/a", false, b), b);
  // the PR path's rule, unchanged
  for (const b of ["-x", "a..b", "a b", "x.lock", "a@{1}", "", "b".repeat(201)]) assert.ok(!validBranch(b), b);
  assert.ok(validBranch("release/2026.11") && validBranch("b".repeat(200)));
});

test("validBranch: 표의 이름마다 git check-ref-format --branch와 같은 답", () => {
  const names = ["main", "release/1.2_x-y", "a.b/c", "a./b", "release/.candidate", ".a", "a/.b", "x.lock", "a.lock/b", "a/b.lock", "a.lock.b", "a..b", "a//b",
    "a/", "a.", "/a", "-a", "a/-b", "HEAD", "a/HEAD", "HEAD/a", "a_b", "lock", ".lock", "a/.lock", "a-", "b".repeat(200)];
  // No user or system git config: the answer is git's own rule.
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(os.tmpdir(), "no-such-gitconfig") };
  for (const b of names) {
    const git = spawnSync("git", ["check-ref-format", "--branch", b], { cwd: os.tmpdir(), env, windowsHide: true }).status === 0;
    assert.equal(validBranch(b), git, b);
  }
});

test("parseCodeRepos: 인증 정보 검사는 긴 주소에도 선형이다(등록부도 길이 검사 전에 그대로 돈다)", () => {
  const one = (url: string, label?: string) => parseCodeRepos(JSON.stringify([{ name: "r", url, branch: "m" }]), label);
  let t = Date.now();
  const [r] = one(`x://${":".repeat(100_000)}`, "code-repos.json");
  assert.equal(checkManagedRepo(r!, { local: false }), "url is longer than 2000 characters");
  assert.ok(Date.now() - t < 500, `${Date.now() - t} ms`);
  t = Date.now();
  one(`x://${":".repeat(100_000)}`); // CODE_REPOS_FILE: no length limit, still fast
  assert.ok(Date.now() - t < 500, `${Date.now() - t} ms`);
  t = Date.now();
  assert.throws(() => one(`x://${":".repeat(100_000)}@h`, "code-repos.json"), /credentials$/);
  assert.ok(Date.now() - t < 500, `${Date.now() - t} ms`);
});

test("parseCodeRepos: 인증 정보 검사는 예전 정규식과 같은 것을 받고 거절한다", () => {
  const old = (u: string) => /^https?:\/\/[^/?#]*@/i.test(u) || /^[a-z][a-z0-9+.-]*:\/\/[^/?#@]*:[^/?#@]*@/i.test(u);
  const refused = (u: string) => { try { parseCodeRepos(JSON.stringify([{ name: "r", url: u, branch: "m" }])); return false; } catch (e: any) { assert.match(e.message, /credentials$/); return true; } };
  const cases = ["https://user:tok@host/x.git", "https://tok@h/x", "https://h/a@b/x.git", "ssh://git@h/a", "ssh://u:p@h/a", "git@h:a/b", "x://a:b@c", "x://a@b:c@d", "HTTP://u@h"];
  const alpha = ["a", ":", "/", "@", "?", "#"];
  const all = (n: number): string[] => n === 0 ? [""] : all(n - 1).flatMap((s) => alpha.map((c) => s + c));
  for (const tail of [0, 1, 2, 3, 4, 5, 6].flatMap(all)) cases.push(`x://${tail}`, `https://${tail}`);
  for (const u of cases) if (u) assert.equal(refused(u), old(u), u);
});

test("parseCodeRepos: 글머리는 기본 CODE_REPOS_FILE, 등록부는 code-repos.json", () => {
  assert.throws(() => parseCodeRepos("{"), /^Error: CODE_REPOS_FILE: not valid JSON$/);
  assert.throws(() => parseCodeRepos("[1]", "code-repos.json"), /^Error: code-repos\.json: item 0 must be an object$/);
});

test("parseCodeRepos: 등록부는 대소문자만 다른 이름을 중복으로 거절하고, 손으로 쓴 파일은 지금처럼 받는다", () => {
  const two = JSON.stringify([{ name: "Api", url: "https://h/a", branch: "m" }, { name: "api", url: "https://h/b", branch: "m" }]);
  assert.throws(() => parseCodeRepos(two, "code-repos.json"), /^Error: code-repos\.json: duplicate name "api"$/);
  assert.deepEqual(parseCodeRepos(two).map((r) => r.name), ["Api", "api"]);
});

test("parseCodeRepos: 등록부는 1 MiB와 50개를 넘으면 통째로 거절한다(손으로 쓴 파일은 상한 없음)", () => {
  const many = (n: number) => JSON.stringify(Array.from({ length: n }, (_, i) => ({ name: `r${i}`, url: "https://h/a", branch: "m" })));
  assert.equal(parseCodeRepos(many(50), "code-repos.json").length, 50);
  assert.throws(() => parseCodeRepos(many(51), "code-repos.json"), /^Error: code-repos\.json: at most 50 items$/);
  assert.equal(parseCodeRepos(many(51)).length, 51);
  const big = JSON.stringify([{ name: "r", url: "https://h/a", branch: "m", pad: "x".repeat(1 << 20) }]);
  assert.throws(() => parseCodeRepos(big, "code-repos.json"), /^Error: code-repos\.json: file is larger than 1 MiB$/);
  assert.equal(parseCodeRepos(big).length, 1);
});

test("parseCodeRepos: skip이면 규칙에 걸린 항목만 알리고 빼며, 배열이 아니거나 객체가 아닌 항목이 있으면 통째로 거절한다", () => {
  const left: [number, string | null, string][] = [];
  const o = { local: false, skip: (i: number, n: string | null, why: string) => left.push([i, n, why]) };
  const items = [{ name: "ok", url: "https://h/ok", branch: "m" }, { name: "tok", url: "https://u:secret@h/x", branch: "m" }, { name: "../x", url: "https://h/x", branch: "m" },
    { name: "ext", url: "ext::sh", branch: "m" }, { name: "OK", url: "https://h/b", branch: "m" }, { name: "br", url: "https://h/b", branch: "a.lock/b" }, { name: "ext", url: "https://h/e", branch: "m" }];
  assert.deepEqual(parseCodeRepos(JSON.stringify(items), "code-repos.json", o).map((r) => r.name), ["ok", "ext"]);
  assert.deepEqual(left, [[1, "tok", "url must not contain credentials"], [2, null, "invalid repository name"], [3, "ext", "url must be https://, http://, ssh:// or user@host:path"],
    [4, "OK", 'duplicate name "OK"'], [5, "br", "branch must be a valid git branch name (A-Z a-z 0-9 . _ / -)"]]);
  assert.ok(!JSON.stringify(left).includes("secret"));
  assert.throws(() => parseCodeRepos(JSON.stringify([{ name: "bad" }, 1]), "code-repos.json", o), /^Error: code-repos\.json: item 1 must be an object$/);
  assert.throws(() => parseCodeRepos("{}", "code-repos.json", o), /must be an array$/);
  // without skip the first broken item fails the list, as the PUT answers it
  assert.throws(() => parseCodeRepos(JSON.stringify(items), "code-repos.json", { local: false }), /^Error: code-repos\.json: item 1: url must not contain credentials$/);
});

test("readRegistry: 없으면 [], 1 MiB를 넘으면 읽지 않고 거절한다", async () => {
  const fs = await import("node:fs");
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "reg-read-"));
  try {
    assert.equal(await readRegistry(path.join(d, "none.json"), "code-repos.json"), "[]");
    fs.writeFileSync(path.join(d, "a.json"), "[1]");
    assert.equal(await readRegistry(path.join(d, "a.json"), "code-repos.json"), "[1]");
    fs.writeFileSync(path.join(d, "big.json"), "x".repeat((1 << 20) + 1));
    await assert.rejects(readRegistry(path.join(d, "big.json"), "review-repos.json"), /^Error: review-repos\.json: file is larger than 1 MiB$/);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
