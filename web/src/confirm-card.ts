// Confirmation cards (docs/superpowers/specs/2026-12-11-confirm-cards-design.md): pure logic, no import, the same bytes on the web
// screen and the app screen (test/desktop-web/visual-parity.test.ts). The server checks every card; this reads defensively.

export type CardSpec =
  | { kind: "question"; questions: { question: string; options: string[]; multiple: boolean }[] }
  | { kind: "approval"; title: string; rows: { name: string; value: string }[]; note?: string };
// selected: the chosen options' texts (history carries texts, the stream carries numbers: both end up here)
export type CardResult =
  | { state: "answered"; answers: { selected: string[]; text: string }[] }
  | { state: "approved" | "no_answer" | "cancelled" }
  | { state: "rejected"; reason: string };
// result absent and open true: a card waiting for an answer (live); both absent: a call from the history without a result yet (see settle)
export type CardLine = { id: string; spec: CardSpec; open?: true; expiresAt?: string; result?: CardResult };
export type CardEvent =
  | ({ type: "card"; id: string; state: "open"; expiresAt: string } & CardSpec)
  | { type: "card"; id: string; state: "answered"; answers: { picked: number[]; text: string }[] }
  | { type: "card"; id: string; state: "approved" | "no_answer" | "cancelled" }
  | { type: "card"; id: string; state: "rejected"; reason: string };
export type Draft = { picked: number[]; text: string };

export const TOOL = "ask_user";
export const NO_ANSWER_HINT = "에이전트가 답을 기다리고 있습니다";
export const SAFETY_NOTE = "에이전트가 스스로 묻는 확인입니다. 거절해도 플랫폼이 그 일을 막지는 않습니다.";
export const kindLabel = (s: CardSpec) => (s.kind === "question" ? "질문 카드" : "승인 카드");
export const openedNotice = (s: CardSpec) => `${kindLabel(s)}가 열렸습니다`;
export const tabTitle = (title: string) => `확인 필요 · ${title}`;
export const headline = (s: CardSpec) => (s.kind === "question" ? s.questions[0]!.question : s.title);
export const clock = (iso: string): string => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
export const answerError = (e: { status?: number; message?: string }, fallback: string): string =>
  e.status === 409 ? "이미 답한 카드입니다" : e.status === 410 ? "기다리는 시간이 지났습니다" : e.status === 404 ? "카드가 닫혔습니다" : fallback;

// Control characters and line separators, built from char codes (the same set as the server's cleaning: C0, DEL, C1, U+2028/2029).
const c = String.fromCharCode;
const CTRL = new RegExp(`[${c(0)}-${c(31)}${c(127)}-${c(159)}${c(0x2028)}${c(0x2029)}]`, "g");
export const oneLine = (s: string) => s.replace(CTRL, " ").trim();
const str = (v: unknown, max: number): string | undefined => { if (typeof v !== "string") return undefined; const t = oneLine(v); return t && t.length <= max ? t : undefined; };
const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);

// A card from the arguments of an ask_user call (the history); undefined when it does not fit the limits (then the call stays a tool line).
export function parseSpec(args: unknown): CardSpec | undefined {
  const a = obj(args);
  if (!a) return undefined;
  if (a.kind === "question") {
    if (!Array.isArray(a.questions) || a.questions.length < 1 || a.questions.length > 4) return undefined;
    const questions: { question: string; options: string[]; multiple: boolean }[] = [];
    for (const q of a.questions) {
      const o = obj(q), question = str(o?.question, 300);
      if (!o || !question || !Array.isArray(o.options) || o.options.length < 2 || o.options.length > 5) return undefined;
      const options = o.options.map((x) => str(x, 100));
      if (options.some((x) => x === undefined) || new Set(options).size !== options.length) return undefined;
      questions.push({ question, options: options as string[], multiple: o.multiple === true });
    }
    return { kind: "question", questions };
  }
  if (a.kind === "approval") {
    const title = str(a.title, 120), rows: { name: string; value: string }[] = [];
    if (!title) return undefined;
    if (a.rows !== undefined) {
      if (!Array.isArray(a.rows) || a.rows.length > 8) return undefined;
      for (const r of a.rows) { const o = obj(r), name = str(o?.name, 40), value = str(o?.value, 200); if (!name || !value) return undefined; rows.push({ name, value }); }
    }
    const note = a.note === undefined ? undefined : str(a.note, 200);
    if (a.note !== undefined && !note) return undefined;
    return { kind: "approval", title, rows, ...(note ? { note } : {}) };
  }
  return undefined;
}

// The text of an ask_user tool result: an outcome JSON gives the result; "cancelled" (an error result) gives cancelled.
export function resultOf(text: string, isError: boolean): CardResult | undefined {
  if (isError) return text.trim() === "cancelled" ? { state: "cancelled" } : undefined;
  let j: unknown;
  try { j = JSON.parse(text); } catch { return undefined; }
  const o = obj(j);
  if (!o) return undefined;
  if (o.outcome === "approved") return { state: "approved" };
  if (o.outcome === "no_answer") return { state: "no_answer" };
  if (o.outcome === "rejected") return { state: "rejected", reason: typeof o.reason === "string" ? o.reason : "" };
  if (o.outcome === "answered" && Array.isArray(o.answers))
    return { state: "answered", answers: o.answers.map((x) => { const r = obj(x); return { selected: Array.isArray(r?.selected) ? r.selected.filter((s): s is string => typeof s === "string") : [], text: typeof r?.text === "string" ? r.text : "" }; }) };
  return undefined;
}

// A stream or status event as a typed card event; anything else (other events, a shape that does not fit) is undefined.
export function parseEvent(raw: unknown): CardEvent | undefined {
  const e = obj(raw);
  if (!e || e.type !== "card" || typeof e.id !== "string" || typeof e.state !== "string") return undefined;
  const id = e.id;
  if (e.state === "open") {
    const spec = parseSpec(e);
    return spec && typeof e.expiresAt === "string" ? { type: "card", id, state: "open", expiresAt: e.expiresAt, ...spec } : undefined;
  }
  if (e.state === "answered") {
    if (!Array.isArray(e.answers)) return undefined;
    return { type: "card", id, state: "answered", answers: e.answers.map((x) => { const r = obj(x); return { picked: Array.isArray(r?.picked) ? r.picked.filter((n): n is number => Number.isInteger(n)) : [], text: typeof r?.text === "string" ? r.text : "" }; }) };
  }
  if (e.state === "approved" || e.state === "no_answer" || e.state === "cancelled") return { type: "card", id, state: e.state };
  if (e.state === "rejected") return { type: "card", id, state: "rejected", reason: typeof e.reason === "string" ? e.reason : "" };
  return undefined;
}

// What a closing event says, in the card's own terms (option numbers become the option texts).
export function closing(spec: CardSpec, e: Exclude<CardEvent, { state: "open" }>): CardResult {
  if (e.state !== "answered") return e.state === "rejected" ? { state: "rejected", reason: e.reason } : { state: e.state };
  const qs = spec.kind === "question" ? spec.questions : [];
  return { state: "answered", answers: e.answers.map((a, i) => ({ selected: a.picked.map((n) => qs[i]?.options[n]).filter((s): s is string => s !== undefined), text: a.text })) };
}

// The collapsed form, one line per question (an approval is one line). An unresolved call (no result) reads as cancelled.
export function collapsed(spec: CardSpec, result: CardResult | undefined): string[] {
  const r = result ?? { state: "cancelled" as const };
  if (spec.kind === "approval")
    return [`${spec.title} — ${r.state === "approved" ? "승인함" : r.state === "rejected" ? `거절함${r.reason ? `: ${r.reason}` : ""}` : r.state === "no_answer" ? "답 없음" : "취소됨"}`];
  if (r.state !== "answered") return [`${spec.questions[0]!.question} — ${r.state === "no_answer" ? "답 없음" : "취소됨"}`];
  return spec.questions.map((q, i) => {
    const a = r.answers[i];
    return `${q.question} — ${[a?.selected.join(", "), a?.text ? `직접 입력: ${a.text}` : ""].filter(Boolean).join(" · ")}`;
  });
}

export const drafts = (spec: CardSpec): Draft[] => (spec.kind === "question" ? spec.questions.map(() => ({ picked: [], text: "" })) : []);
// Picking: one-choice replaces (and clears the typed text), multiple toggles.
export function pick(spec: CardSpec, d: Draft[], q: number, option: number): Draft[] {
  const multiple = spec.kind === "question" && spec.questions[q]?.multiple === true;
  return d.map((x, i) => i !== q ? x : multiple ? { ...x, picked: x.picked.includes(option) ? x.picked.filter((n) => n !== option) : [...x.picked, option] } : { picked: [option], text: "" });
}
// Typing: in a one-choice question, text clears the chosen option.
export function typeText(spec: CardSpec, d: Draft[], q: number, text: string): Draft[] {
  const multiple = spec.kind === "question" && spec.questions[q]?.multiple === true;
  return d.map((x, i) => i !== q ? x : { picked: !multiple && text.trim() ? [] : x.picked, text });
}
// Every question answered: one-choice has exactly one of an option or text, multiple has at least one of them.
export const complete = (spec: CardSpec, d: Draft[]): boolean =>
  spec.kind === "question" && d.length === spec.questions.length && spec.questions.every((q, i) => {
    const n = d[i]!.picked.length + (d[i]!.text.trim() ? 1 : 0);
    return q.multiple ? n >= 1 : n === 1;
  });
export const answerBody = (id: string, d: Draft[]) => ({ id, answers: d.map((x) => ({ picked: [...x.picked].sort((a, b) => a - b), text: oneLine(x.text) })) });
export const approveBody = (id: string) => ({ id, approve: true });
export const rejectBody = (id: string, reason: string) => { const r = oneLine(reason); return { id, approve: false, ...(r ? { reason: r } : {}) }; };

type CardLike = { role: string; text: string; card?: CardLine };
const cardLine = <L extends CardLike>(c: CardLine): L => ({ role: "card", text: headline(c.spec), card: c }) as L;

// A card event applied to the lines: open adds the card, a closing event ends it. A second open of a card already shown keeps that
// line (its draft) and only moves it to the end: an open card is the last line of its turn (a replay may have put events after it).
// A closing event for a card not shown is dropped (the history draws it).
export function applyEvent<L extends CardLike>(lines: L[], e: CardEvent): L[] {
  const i = lines.findIndex((l) => l.card?.id === e.id);
  if (e.state === "open") {
    if (i >= 0) return !lines[i]!.card!.open || i === lines.length - 1 ? lines : [...lines.slice(0, i), ...lines.slice(i + 1), lines[i]!];
    const { type: _t, id, state: _s, expiresAt, ...spec } = e;
    return [...lines, cardLine<L>({ id, spec: spec as CardSpec, open: true, expiresAt })];
  }
  if (i < 0) return lines;
  const c = lines[i]!.card!, { open: _o, ...rest } = c;
  return lines.map((l, j) => (j === i ? { ...l, card: { ...rest, result: closing(c.spec, e) } } : l));
}
// A status read: the session has at most one waiting card (`open`, the status's card; none while it has none). Any other open card
// was closed elsewhere (the record draws it later) and goes; the reported one is added, or kept with its draft when already shown.
export function reconcile<L extends CardLike>(lines: L[], open: CardEvent | undefined): L[] {
  const stale = (l: L) => l.card?.open === true && l.card.id !== open?.id;
  const kept = lines.some(stale) ? lines.filter((l) => !stale(l)) : lines;
  return open ? applyEvent(kept, open) : kept;
}
// The lines a history read shows while the turn still runs: the open card stays (the read has only its call, without a result), last.
export const withOpen = <L extends CardLike>(shown: L[], next: L[]): L[] => {
  const open = shown.filter((l) => l.card?.open === true);
  return open.length ? [...next, ...open] : next;
};
export const hasOpen = (lines: CardLike[]): boolean => lines.some((l) => l.card?.open === true);
// Calls from the history without a result: while a turn runs those after the last user line belong to it (the stream or the status
// brings its card), every other one is a card nobody can answer any more: cancelled.
export function settle<L extends CardLike>(lines: L[], running: boolean): L[] {
  const lastUser = lines.map((l) => l.role).lastIndexOf("user");
  const out: L[] = [];
  lines.forEach((l, i) => {
    const c = l.card;
    if (!c || c.open || c.result) out.push(l);
    else if (!(running && i > lastUser)) out.push({ ...l, card: { ...c, result: { state: "cancelled" } } });
  });
  return out;
}
