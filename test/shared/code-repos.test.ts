import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { checkManagedRepo, parseCodeRepos, validBranch } from "../../src/shared/code-repos.ts";

const ok = (url: string, local = false, branch = "main") => checkManagedRepo({ name: "r", url, branch }, { local }) === null;

test("checkManagedRepo: 원격 주소만 받고, 호스트는 -로 시작하지 않는다", () => {
  for (const u of ["https://git.example.com/a.git", "http://h:8080/a", "HTTPS://h/a", "ssh://git@h:22/a.git", "ssh://h/a", "git@github.com:team/a.git", "u.name@h-1.corp:a/b"]) assert.ok(ok(u), u);
  for (const u of ["ext::sh -c x", "git://h/a", "file:///srv/a", "a/b", "./a", "-oProxyCommand=x", "ssh://-oProxyCommand=x/a", "ssh://git@-x/a", "ssh://-x@h/a", "https://-h/a",
    "https://", "git@-h:a", "-u@h:a", "u@h:", "h:a", "C:/repos/a", "/srv/a", "https://h/a b", "https://h/a\n"]) assert.ok(!ok(u), u); // credentials are parseCodeRepos's check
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

test("checkManagedRepo: ?와 #은 주소 어디에도 받지 않는다(로컬 폴더 포함)", () => {
  for (const u of ["https://h/a?x=1", "https://h/a#x", "git@h:a?b", "ssh://h/a#b"]) assert.equal(checkManagedRepo({ name: "r", url: u, branch: "m" }, { local: false }), "url must not contain ? or #", u);
  assert.ok(!ok("C:/repos/C#", true));
});

test("checkManagedRepo: 브랜치는 PR 대상 브랜치와 같은 이름 규칙", () => {
  for (const b of ["a..b", "a//b", "x.lock", "a/", "a.", "/a", "-a"]) assert.ok(!ok("https://h/a", false, b), b);
  for (const b of ["main", "release/1.2_x-y", "a.b/c"]) assert.ok(ok("https://h/a", false, b), b);
  // the PR path's rule, unchanged
  for (const b of ["-x", "a..b", "a b", "x.lock", "a@{1}", "", "b".repeat(201)]) assert.ok(!validBranch(b), b);
  assert.ok(validBranch("release/2026.11") && validBranch("b".repeat(200)));
});

test("parseCodeRepos: 등록부는 긴 주소를 정규식 전에 넘기고, 손으로 쓴 파일의 인증 검사는 선형이다", () => {
  const one = (url: string, label?: string) => parseCodeRepos(JSON.stringify([{ name: "r", url, branch: "m" }]), label);
  let t = Date.now();
  const [r] = one(`x://${":".repeat(100_000)}`, "code-repos.json");
  assert.equal(checkManagedRepo(r!, { local: false }), "url is longer than 2000 characters");
  assert.ok(Date.now() - t < 500, `${Date.now() - t} ms`);
  t = Date.now();
  one(`x://${":".repeat(100_000)}`); // CODE_REPOS_FILE: no length limit, still fast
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
