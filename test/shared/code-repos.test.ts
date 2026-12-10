import assert from "node:assert/strict";
import { test } from "node:test";
import { checkManagedRepo, parseCodeRepos } from "../../src/shared/code-repos.ts";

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

test("parseCodeRepos: 글머리는 기본 CODE_REPOS_FILE, 등록부는 code-repos.json", () => {
  assert.throws(() => parseCodeRepos("{"), /^Error: CODE_REPOS_FILE: not valid JSON$/);
  assert.throws(() => parseCodeRepos("[1]", "code-repos.json"), /^Error: code-repos\.json: item 0 must be an object$/);
});
