// 문항 (프로파일 시험): the form of one item, and the question behind a rating.
import { splitAttach, toChat } from "./history.ts";

export type TestItem = { id: string; question: string; lot?: string; note?: string; must: string[][]; mustNot: string[]; files: string[] };
export type TestSet = { id: string; name: string; items: TestItem[]; createdAt: string; updatedAt: string };
export type TestSetRow = Omit<TestSet, "items"> & { items: number };
export type ItemForm = { question: string; lot: string; note: string; must: string; mustNot: string; files: string };

export const EMPTY: ItemForm = { question: "", lot: "", note: "", must: "", mustNot: "", files: "" };
// One entry a line; the expressions of one "must" entry are separated by "|".
export const formOf = (i: TestItem): ItemForm => ({
  question: i.question, lot: i.lot ?? "", note: i.note ?? "", must: i.must.map((m) => m.join(" | ")).join("\n"), mustNot: i.mustNot.join("\n"), files: i.files.join("\n"),
});

const lines = (s: string) => s.split("\n").map((l) => l.trim()).filter(Boolean);
export function bodyOf(f: ItemForm): { body: Omit<TestItem, "id"> } | { error: string } {
  if (!f.question.trim()) return { error: "질문을 적으세요" };
  if (f.question.length > 20_000) return { error: "질문은 20,000자까지입니다" };
  const must = lines(f.must).map((l) => l.split("|").map((x) => x.trim()).filter(Boolean)).filter((m) => m.length), mustNot = lines(f.mustNot), files = lines(f.files);
  if ([must, mustNot, files].some((r) => r.length > 20)) return { error: "규칙은 종류마다 20줄까지입니다" };
  if (must.some((m) => m.length > 10)) return { error: "한 줄에 적는 표현은 10개까지입니다" };
  if ([...must.flat(), ...mustNot, ...files].some((x) => x.length > 200)) return { error: "표현 하나는 200자까지입니다" };
  const lot = f.lot.trim(), note = f.note.trim();
  return { body: { question: f.question.trim(), ...(lot ? { lot } : {}), ...(note ? { note } : {}), must, mustNot, files } };
}

export const rulesText = (i: Pick<TestItem, "must" | "mustNot" | "files">) =>
  [i.must.length && `들어가야 할 말 ${i.must.length}`, i.mustNot.length && `들어가면 안 되는 말 ${i.mustNot.length}`, i.files.length && `읽어야 할 파일 ${i.files.length}`].filter(Boolean).join(" · ") || "사람이 채점";

// The whole question a rated answer belongs to, from its session's history: the last one sent by the answer's time, or without a time the
// last one that starts with the excerpt the rating kept. earlier: the conversation had begun before it. files: attachments it came with.
export function findQuestion(history: unknown[], r: { question?: string; answerAt?: number }): { question: string; earlier: boolean; files: string[] } | null {
  const asked = toChat(history).filter((l) => l.role === "user"), head = r.question;
  if (!head) return null;
  const starts = (t: string) => t.startsWith(head);
  let i = -1;
  asked.forEach((l, n) => { if ((r.answerAt === undefined || (l.at !== undefined && l.at <= r.answerAt)) && starts(l.text)) i = n; });
  if (i < 0) return null;
  const { message, files } = splitAttach(asked[i]!.text);
  return { question: message, earlier: i > 0, files };
}
