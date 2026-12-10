import assert from "node:assert/strict";
import { test } from "node:test";
import { checkReviewRows, choices, COMMENTS, refreshed, REVIEW_DESC, REVIEW_NOTE, REVIEW_SAVED, trimmedReview, warningText } from "../../desktop/web/src/admin/review-repos-form.ts";
import type { ReviewRepo, ReviewReposView } from "../../desktop/web/src/admin/review-repos-form.ts";

const I = (github: string, repo = "app", profile = "rev", comments: ReviewRepo["comments"] = "summary"): ReviewRepo => ({ github, repo, profile, comments });
const view = (over: Partial<ReviewReposView> = {}): ReviewReposView => ({ file: "/nfs/agent/registry/review-repos.json", items: [], error: null, warnings: [], ...over });

test("문구: 설명, 고정 안내, 저장 뒤, 댓글 방식", () => {
  assert.equal(REVIEW_DESC, "GitHub 저장소의 PR을 어느 프로파일로 리뷰할지 정합니다. 리뷰 연결 서비스가 읽습니다.");
  assert.equal(REVIEW_NOTE, "리뷰 연결 서비스에 REVIEW_REPOS_FILE을 적어 두었다면 이 목록은 쓰이지 않습니다.");
  assert.equal(REVIEW_SAVED, "저장했습니다. 리뷰 연결 서비스의 다음 요청부터 적용됩니다.");
  assert.deepEqual(COMMENTS, [["summary", "요약 댓글"], ["inline", "줄별 댓글"]]);
});

test("choices: 없는 값은 (없음)으로 남기고, 빈 값은 고르세요", () => {
  assert.deepEqual(choices(["a", "b"], "a"), [{ value: "a", label: "a" }, { value: "b", label: "b" }]);
  assert.deepEqual(choices(["a"], "gone"), [{ value: "gone", label: "(없음) gone" }, { value: "a", label: "a" }]);
  assert.deepEqual(choices([], ""), [{ value: "", label: "고르세요" }]);
  assert.deepEqual(choices(null, "app"), [{ value: "app", label: "app" }]); // list not loaded: not marked as removed
});

test("warningText: 경고 네 가지를 저장된 항목의 이름으로, github은 대소문자를 가리지 않는다", () => {
  const v = view({
    items: [I("t/a", "app", "nobody"), I("t/b", "lib"), I("t/c"), I("T/D", "gone")],
    warnings: [{ github: "t/a", why: "profile not found" }, { github: "t/b", why: "profile does not read this repository" }, { github: "t/c", why: "profile does not read pull requests" }, { github: "T/D", why: "repository is not registered" }],
  });
  assert.equal(warningText(v, "t/a"), "프로파일 nobody이 없습니다.");
  assert.equal(warningText(v, "t/b"), "프로파일 rev의 코드 저장소 칸에 lib가 없습니다.");
  assert.equal(warningText(v, "t/c"), "프로파일 rev의 PR(병합 전 코드) 읽기가 꺼져 있습니다.");
  assert.equal(warningText(v, " t/d "), "코드 저장소 gone가 위 목록에 없습니다.");
  assert.equal(warningText(v, "t/new"), "");
});

test("checkReviewRows·trimmedReview: 빈 칸, owner/저장소, 중복(대소문자 무시), 200개", () => {
  assert.equal(checkReviewRows([I(" t/a "), I("t/b", "lib", "rev", "inline")]), "");
  assert.deepEqual(trimmedReview([I(" t/a ")]), [I("t/a")]);
  assert.match(checkReviewRows([I("")]), /1번째 줄: GitHub 저장소를 입력하세요/);
  for (const g of ["noslash", "a/b/c", "a b/c", "가/나"]) assert.match(checkReviewRows([I(g)]), /owner\/저장소/, g);
  assert.match(checkReviewRows([I("T/A"), I("t/a")]), /중복됩니다: t\/a/);
  assert.match(checkReviewRows([I("t/a", "")]), /t\/a: 코드 저장소를 고르세요/);
  assert.match(checkReviewRows([I("t/a", "app", "")]), /t\/a: 프로파일을 고르세요/);
  assert.match(checkReviewRows(Array.from({ length: 201 }, (_, i) => I(`t/r${i}`))), /200개까지/);
});

test("refreshed: 위 표를 저장한 뒤 새 경고를 받고, 저장하지 않은 고침은 그대로 둔다", () => {
  const old = view({ items: [I("t/a")] });
  const fresh = view({ items: [I("t/a")], warnings: [{ github: "t/a", why: "repository is not registered" }] });
  assert.deepEqual(refreshed(old, fresh, [I(" t/a ")]), { view: fresh, rows: [I("t/a")] }); // only spaces: nothing unsaved
  const edited = [I("t/a"), I("t/new")];
  assert.deepEqual(refreshed(old, fresh, edited), { view: fresh, rows: edited });
  assert.deepEqual(refreshed(null, fresh, []), { view: fresh, rows: [I("t/a")] });
});
