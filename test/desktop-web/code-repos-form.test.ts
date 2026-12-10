import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkRows, removedNote, SAVED, savedNames, statusLines, trimmed, urlHelp } from "../../desktop/web/src/admin/code-repos-form.ts";
import type { CodeReposView } from "../../desktop/web/src/admin/code-repos-form.ts";

const view = (over: Partial<CodeReposView> = {}): CodeReposView => ({ source: "registry", file: "/nfs/agent/registry/code-repos.json", repos: [], local: false, error: null, servers: [], ...over });

test("statusLines: 파일 관리, git 없음, 자기 파일을 읽는 서버, 오류를 정해진 글로", () => {
  assert.deepEqual(statusLines(view()), []);
  assert.deepEqual(statusLines(view({ source: "file" })), ["서버 설정 파일의 CODE_REPOS_FILE로 관리합니다. 이 화면에서는 고칠 수 없습니다."]);
  assert.deepEqual(statusLines(view({ servers: [{ id: "a:1", code: "no-git" }, { id: "b:2", code: "file" }, { id: "c:3", code: "registry" }], error: "code-repos.json: not valid JSON" })), [
    "서버 a:1에 git이 없어 코드 읽기가 꺼져 있습니다.",
    "서버 b:2는 자신의 CODE_REPOS_FILE을 읽습니다. 이 목록이 적용되지 않습니다.",
    "code-repos.json: not valid JSON",
  ]);
  assert.deepEqual(statusLines(view({ source: "file", servers: [{ id: "b:2", code: "file" }] })), ["서버 설정 파일의 CODE_REPOS_FILE로 관리합니다. 이 화면에서는 고칠 수 없습니다."]);
});

test("문구: 저장 뒤, 지우기, 주소 도움말은 local에 따라 로컬 폴더 설명을 넣거나 뺀다", () => {
  assert.equal(SAVED, "저장했습니다. 새 세션부터 적용됩니다. 프로파일의 코드 저장소 칸에 이름을 적어야 그 프로파일이 읽습니다.");
  assert.equal(removedNote("app"), "받아 둔 사본 폴더(agent/code/app)는 남습니다. 같은 이름을 다른 주소로 다시 쓰려면 그 폴더를 지워야 합니다.");
  assert.match(urlHelp(true), /절대 경로 폴더/);
  assert.doesNotMatch(urlHelp(false), /폴더/);
  for (const t of [urlHelp(true), urlHelp(false)]) assert.doesNotMatch(t, /:\/\//); // the built screen must hold no absolute address
});

test("checkRows·trimmed: 빈 칸, 이름 규칙, 중복, 50개", () => {
  const r = (name: string, url = "https://h/x", branch = "main") => ({ name, url, branch });
  assert.equal(checkRows([r(" a "), r("b.c_d-1")]), "");
  assert.deepEqual(trimmed([r(" a ", " u ", " m ")]), [r("a", "u", "m")]);
  assert.match(checkRows([r("")]), /1번째 줄: 이름을 입력하세요/);
  for (const n of ["-a", ".a", "a b", "a..b", "가", "a".repeat(65)]) assert.match(checkRows([r(n)]), /이름은/, n);
  assert.match(checkRows([r("a"), r("a ")]), /중복됩니다: a/);
  assert.match(checkRows([r("a", " ")]), /a: 주소를 입력하세요/);
  assert.match(checkRows([r("a", "u", "")]), /a: 브랜치를 입력하세요/);
  assert.match(checkRows(Array.from({ length: 51 }, (_, i) => r(`r${i}`))), /50개까지/);
});

test("savedNames: 목록을 읽지 못했으면(error) 리뷰 연결에 '불러오지 않음'(null)을 넘긴다", () => {
  const r = (name: string) => ({ name, url: "https://h/x", branch: "main" });
  assert.equal(savedNames(null), null);
  assert.deepEqual(savedNames(view({ repos: [r("a"), r("b")] })), ["a", "b"]);
  assert.equal(savedNames(view({ error: "code-repos.json: not valid JSON" })), null);
});

test("저장하는 동안 두 표의 입력 전체가 fieldset으로 막힌다", () => {
  for (const f of ["CodeRepos.tsx", "ReviewRepos.tsx"]) {
    const src = readFileSync(new URL(`../../desktop/web/src/admin/${f}`, import.meta.url), "utf8");
    const open = src.indexOf("<fieldset disabled={busy}>"), close = src.indexOf("</fieldset>");
    assert.ok(open > 0 && close > open, f);
    for (const part of ["<table", "저장</button>", "onClick={add}"]) { const at = src.indexOf(part); assert.ok(at > open && at < close, `${f}: ${part}`); }
  }
});
