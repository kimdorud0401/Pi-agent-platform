import assert from "node:assert/strict";
import { test } from "node:test";
import { parseReviewRepos } from "../../src/shared/review-repos.ts";

const item = { github: "Team/Repo", repo: "equip-control", profile: "code-review", comments: "inline" };
const rejects = (text: string, re: RegExp) => assert.throws(() => parseReviewRepos(text), re);

test("정상 항목을 읽는다", () => {
  assert.deepEqual(parseReviewRepos(JSON.stringify([item])), [item]);
});

test("comments가 없으면 summary", () => {
  const { comments, ...rest } = item;
  assert.equal(parseReviewRepos(JSON.stringify([rest]))[0].comments, "summary");
});

test("틀린 comments는 거부한다", () => {
  rejects(JSON.stringify([{ ...item, comments: "all" }]), /^Error: REVIEW_REPOS_FILE: item 0: comments must be "summary" or "inline"$/);
});

test("github 중복은 대소문자를 가리지 않고 거부한다", () => {
  rejects(JSON.stringify([item, { ...item, github: "team/repo" }]), /REVIEW_REPOS_FILE: duplicate github "team\/repo"/);
});

test("모양이 틀린 목록을 거부한다", () => {
  rejects("{", /REVIEW_REPOS_FILE: not valid JSON/);
  rejects("{}", /REVIEW_REPOS_FILE: must be an array/);
  rejects("[1]", /REVIEW_REPOS_FILE: item 0 must be an object/);
  rejects(JSON.stringify([{ ...item, github: "no-slash" }]), /item 0: github must be/);
  rejects(JSON.stringify([{ ...item, repo: "../x" }]), /item 0: invalid repo name/);
  rejects(JSON.stringify([{ ...item, profile: 3 }]), /item 0: profile must be a string/);
});

test("등록부 글머리는 review-repos.json이고 항목은 200개까지(손으로 적은 파일에는 상한 없음)", () => {
  assert.throws(() => parseReviewRepos("[1]", "review-repos.json"), /^Error: review-repos\.json: item 0 must be an object$/);
  const many = (n: number) => JSON.stringify(Array.from({ length: n }, (_, i) => ({ ...item, github: `t/r${i}` })));
  assert.equal(parseReviewRepos(many(200), "review-repos.json").length, 200);
  assert.throws(() => parseReviewRepos(many(201), "review-repos.json"), /^Error: review-repos\.json: at most 200 items$/);
  assert.equal(parseReviewRepos(many(201)).length, 201);
});

test("등록부는 owner나 저장소가 .이나 ..이면 거절하고 1 MiB를 넘으면 통째로 거절한다(손으로 적은 파일은 지금처럼)", () => {
  for (const g of ["./repo", "../repo", "team/.", "team/..", "./.."]) {
    assert.throws(() => parseReviewRepos(JSON.stringify([{ ...item, github: g }]), "review-repos.json"), /^Error: review-repos\.json: item 0: github must be owner\/repository$/, g);
    assert.equal(parseReviewRepos(JSON.stringify([{ ...item, github: g }]))[0].github, g);
  }
  for (const g of ["team/.github", "a.b/..c", "_/-"]) assert.equal(parseReviewRepos(JSON.stringify([{ ...item, github: g }]), "review-repos.json")[0].github, g);
  const big = JSON.stringify([{ ...item, pad: "x".repeat(1 << 20) }]);
  assert.throws(() => parseReviewRepos(big, "review-repos.json"), /^Error: review-repos\.json: file is larger than 1 MiB$/);
  assert.equal(parseReviewRepos(big).length, 1);
});
