import { randomUUID } from "node:crypto";
import type { AgentEvent } from "../shared/types.ts";

// A card as the agent asked it (ask_user), after parseCard: every text on one line and within its limit.
export type ConfirmCard =
  | { kind: "question"; questions: { question: string; options: string[]; multiple: boolean }[] }
  | { kind: "approval"; title: string; rows: { name: string; value: string }[]; note?: string };
export type CardEvent = Extract<AgentEvent, { type: "card" }>;
type OpenEvent = Extract<CardEvent, { state: "open" }>;
type ClosedEvent = Exclude<CardEvent, { state: "open" }>;
// The body of POST .../card as the gateway's schema let it through.
export type CardAnswer = { id: string; answers?: { picked?: number[]; text?: string }[]; approve?: boolean; reason?: string };
type Emit = (e: AgentEvent) => void;

// One turn of one session, in memory only and gone when the turn ends: whether the client that sent it takes cards, the card
// waiting for its answer (at most one), the card that closed last (for 409/410), and whether a card of this turn went unanswered.
export type TurnCards = {
  offered: boolean;
  waiting?: { open: OpenEvent; close: (e: ClosedEvent, text?: string) => void };
  last?: { id: string; state: ClosedEvent["state"] };
  noAnswer: boolean;
};

export const NOTE_REJECTED = "사용자가 승인하지 않았다. 그 일을 하지 않는다. 추측으로 다른 길을 택하지 말고, 무엇을 바꾸면 될지 묻거나 이번 답을 끝낸다.";
export const NOTE_NO_ANSWER = "사용자가 기다리는 시간 안에 답하지 않았다. 추측으로 진행하지 않는다. 무엇을 기다리는지 한두 문장으로 말하고 이번 답을 끝낸다.";
const status = (statusCode: number, m: string) => Object.assign(new Error(m), { statusCode });
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

// Line breaks and control characters become spaces and the ends are trimmed; lengths are counted after this.
export const oneLine = (s: string) => s.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ").trim();
const line = (v: unknown, max: number): string | undefined => {
  const s = typeof v === "string" ? oneLine(v) : "";
  return s && s.length <= max ? s : undefined;
};

// ask_user's arguments; a wrong call throws `ask_user: <reason>` and makes no card. Too long is refused, never cut.
export function parseCard(a: unknown): ConfirmCard {
  const bad = (why: string) => new Error(`ask_user: ${why}`);
  const only = (o: Record<string, unknown>, keys: string[]) => {
    const k = Object.keys(o).find((x) => !keys.includes(x));
    if (k !== undefined) throw bad(`unknown field ${JSON.stringify(k)}`);
  };
  if (!isObj(a) || (a.kind !== "question" && a.kind !== "approval")) throw bad('kind must be "question" or "approval"');
  if (a.kind === "question") {
    only(a, ["kind", "questions"]);
    if (!Array.isArray(a.questions) || a.questions.length < 1 || a.questions.length > 4) throw bad("a question card takes 1 to 4 questions");
    return { kind: "question", questions: a.questions.map((q: unknown, i) => {
      const n = `question ${i + 1}`;
      if (!isObj(q)) throw bad(`${n}: question must be 1 to 300 characters on one line`);
      only(q, ["question", "options", "multiple"]);
      const question = line(q.question, 300);
      if (!question) throw bad(`${n}: question must be 1 to 300 characters on one line`);
      const options = Array.isArray(q.options) ? q.options.map((o) => line(o, 100)) : [];
      if (options.length < 2 || options.length > 5 || options.some((o) => !o) || new Set(options).size !== options.length) throw bad(`${n}: options must be 2 to 5 different texts of 1 to 100 characters`);
      if (q.multiple !== undefined && typeof q.multiple !== "boolean") throw bad(`${n}: multiple must be true or false`);
      return { question, options: options as string[], multiple: q.multiple === true };
    }) };
  }
  only(a, ["kind", "title", "rows", "note"]);
  const shape = bad("an approval card takes title (1 to 120 characters), up to 8 rows of { name (1 to 40), value (1 to 200) } and an optional note (up to 200)");
  const title = line(a.title, 120);
  const raw = a.rows ?? [];
  if (!title || !Array.isArray(raw) || raw.length > 8) throw shape;
  const rows = raw.map((r: unknown) => {
    if (!isObj(r)) throw shape;
    only(r, ["name", "value"]);
    const name = line(r.name, 40), value = line(r.value, 200);
    if (!name || !value) throw shape;
    return { name, value };
  });
  const note = a.note === undefined ? undefined : line(a.note, 200);
  if (a.note !== undefined && !note) throw shape;
  return { kind: "approval", title, rows, ...(note ? { note } : {}) };
}

// The cards of every session's current turn (`profile/id`). The manager makes one; the clock is this server's alone (Pi's ui timeout is not used).
export function createConfirmCards(cfg: { waitMin: number }) {
  const turns = new Map<string, TurnCards>();
  const waitMs = cfg.waitMin * 60_000;

  // The ask_user handler: opens a card and settles with the result text once the user answers, the wait runs out or the turn is
  // aborted (`cancelled`), whichever comes first. The open and closed events go out through `emit`, the turn's event path.
  async function ask(key: string, args: unknown, signal: AbortSignal, emit: Emit): Promise<string> {
    const t = turns.get(key);
    if (!t?.offered) throw new Error("confirmation cards are not available in this conversation");
    if (t.waiting) throw new Error("another card is waiting for an answer: ask one card at a time");
    if (t.noAnswer) throw new Error("the user did not answer the last card: do not ask again in this turn");
    const card = parseCard(args);
    if (signal.aborted) throw new Error("cancelled");
    const id = randomUUID();
    const open = { type: "card", id, state: "open", expiresAt: new Date(Date.now() + waitMs).toISOString(), ...card } as OpenEvent;
    return new Promise<string>((resolve, reject) => {
      // Whichever of answer, expiry and abort comes first closes the card, in one synchronous step; the others find it closed.
      const close = (e: ClosedEvent, text?: string) => {
        if (t.waiting?.open !== open) return;
        t.waiting = undefined;
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        t.last = { id, state: e.state };
        if (e.state === "no_answer") t.noAnswer = true;
        emit(e);
        if (text === undefined) reject(new Error("cancelled")); else resolve(text);
      };
      const onAbort = () => close({ type: "card", id, state: "cancelled" });
      const timer = setTimeout(() => close({ type: "card", id, state: "no_answer" }, JSON.stringify({ outcome: "no_answer", waitedMinutes: cfg.waitMin, note: NOTE_NO_ANSWER })), waitMs);
      t.waiting = { open, close };
      signal.addEventListener("abort", onAbort, { once: true });
      emit(open);
    });
  }

  // POST .../card: closes the waiting card with the user's answer (its closed event goes out before this returns).
  function answer(key: string, b: CardAnswer): void {
    const t = turns.get(key), w = t?.waiting;
    if (!w || w.open.id !== b.id) {
      const last = t?.last?.id === b.id ? t.last.state : undefined;
      if (last === "no_answer") throw status(410, "card expired");
      if (last && last !== "cancelled") throw status(409, "card already answered");
      throw status(404, "card not found");
    }
    const mismatch = () => status(400, "answer does not match the card");
    const o = w.open, id = o.id;
    if (o.kind === "approval") {
      if (typeof b.approve !== "boolean" || b.answers !== undefined || (b.approve && b.reason !== undefined)) throw mismatch();
      if (b.approve) return w.close({ type: "card", id, state: "approved" }, JSON.stringify({ outcome: "approved" }));
      const reason = oneLine(b.reason ?? "");
      return w.close({ type: "card", id, state: "rejected", reason }, JSON.stringify({ outcome: "rejected", reason, note: NOTE_REJECTED }));
    }
    if (b.approve !== undefined || b.reason !== undefined || !Array.isArray(b.answers) || b.answers.length !== o.questions.length) throw mismatch();
    const answers = o.questions.map((q, i) => {
      const a = b.answers![i]!, picked = a.picked ?? [], text = oneLine(a.text ?? "");
      const inRange = picked.every((n) => Number.isInteger(n) && n >= 0 && n < q.options.length) && new Set(picked).size === picked.length;
      const given = picked.length + (text ? 1 : 0); // a single choice is one option or the typed text, never both
      if (!inRange || (q.multiple ? given < 1 : given !== 1)) throw mismatch();
      return { picked, text };
    });
    const result = { outcome: "answered", answers: o.questions.map((q, i) => ({ question: q.question, selected: answers[i]!.picked.map((n) => q.options[n]!), text: answers[i]!.text })) };
    w.close({ type: "card", id, state: "answered", answers }, JSON.stringify(result));
  }

  return {
    ask, answer,
    // A turn starts and says whether its client takes cards; end() forgets only that turn (the next one may have begun already).
    begin(key: string, offered: boolean): TurnCards {
      const t: TurnCards = { offered, noAnswer: false };
      turns.set(key, t);
      return t;
    },
    end(key: string, t: TurnCards): void { if (turns.get(key) === t) turns.delete(key); },
    offered: (key: string): boolean => turns.get(key)?.offered === true,
    pending: (key: string): OpenEvent | undefined => turns.get(key)?.waiting?.open,
  };
}
