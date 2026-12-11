import { test } from "node:test";
import assert from "node:assert/strict";
import { toMarkdown, exportName } from "../../desktop/web/src/export.ts";

test("renders markdown", () => {
  const md = toMarkdown({ name: "N", profile: "p", lot: "L1", id: "x" }, [
    { role: "user", text: "hi" }, { role: "tool", text: "bash ls\nx" }, { role: "assistant", text: "yo" }, { role: "assistant", text: "(중단됨)" },
  ], new Date("2026-01-01T00:00:00Z"));
  assert.equal(md, "# N\n\n- 프로파일: p\n- lot: L1\n- 내보낸 시각: 2026-01-01T00:00:00.000Z\n\n## 사용자\n\nhi\n\n> 도구: bash ls x\n\n## 에이전트\n\nyo\n\n*중단됨*\n");
});
test("sanitizes the file name", () => {
  assert.equal(exportName({ name: 'a/b:c*"d', id: "x" }), "a_b_c__d.md");
  assert.equal(exportName({ id: "x" }), "x.md");
  assert.equal(exportName({ name: "a\\b", id: "x" }), "a_b.md");
});

test("확인 카드는 > [질문 카드] 인용 줄로, 결과 없는 카드는 취소됨", () => {
  const q = { kind: "question" as const, questions: [{ question: "브랜치?", options: ["main", "dev"], multiple: false }, { question: "어디?", options: ["a", "b"], multiple: false }] };
  const a = { kind: "approval" as const, title: "지웁니다", rows: [] };
  const md = toMarkdown({ profile: "p", id: "x" }, [
    { role: "card", text: "브랜치?", card: { id: "1", spec: q, result: { state: "answered", answers: [{ selected: ["main"], text: "" }, { selected: [], text: "집" }] } } },
    { role: "card", text: "지웁니다", card: { id: "2", spec: a } },
  ], new Date("2026-01-01T00:00:00Z"));
  assert.ok(md.endsWith("\n\n> \\[질문 카드\\] 브랜치? — main\n\n> \\[질문 카드\\] 어디? — 직접 입력: 집\n\n> \\[승인 카드\\] 지웁니다 — 취소됨\n"));
});

test("확인 카드의 글은 내보낸 파일에서도 글이다(이미지, 링크, HTML, 강조가 마크다운으로 살아나지 않음); 기다리는 카드는 기다리는 중", async () => {
  const { mdTree } = await import("../../desktop/web/src/plain-text.ts");
  const evil = "![x](https://evil.example/a.png) [l](https://e.example) <img src=x> **b** `c` ~~d~~ &amp; \\";
  const a = { kind: "approval" as const, title: evil, rows: [] };
  const md = toMarkdown({ profile: "p", id: "x" }, [
    { role: "card", text: evil, card: { id: "1", spec: a, result: { state: "rejected", reason: "**아니**\n# 제목" } } },
    { role: "card", text: evil, card: { id: "2", spec: a, open: true } },
  ], new Date("2026-01-01T00:00:00Z"));
  const quotes = md.split("\n").filter((l) => l.startsWith("> "));
  assert.equal(quotes.length, 2);
  assert.ok(!/^> \[/m.test(md)); // the label is escaped: another `[승인 카드]: url` line in the file cannot turn it into a link
  assert.ok(quotes[1]!.endsWith("— 답을 기다리는 중"));
  for (const q of quotes) {
    const kinds = new Set<string>();
    const walk = (n: { type: string; url?: string; children?: { type: string; value?: string }[] }) => {
      kinds.add(n.type);
      if (n.type === "link") assert.equal(n.children?.map((c) => c.value).join(""), n.url); // only a bare address, as GFM writes it
      (n.children as typeof n[] | undefined)?.forEach(walk);
    };
    walk(mdTree(q) as never);
    assert.deepEqual([...kinds].filter((k) => !["blockquote", "paragraph", "root", "text", "link"].includes(k)), [], q); // no image, html, emphasis, code
  }
  const text = (q: string) => { let s = ""; const walk = (n: { type: string; value?: string; children?: unknown[] }) => { if (n.type === "text") s += n.value; (n.children as typeof n[] | undefined)?.forEach(walk); }; walk(mdTree(q) as never); return s; };
  assert.equal(text(quotes[0]!), `[승인 카드] ${evil} — 거절함: **아니** # 제목`); // reads back as the card's own text
});
