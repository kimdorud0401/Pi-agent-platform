import type { Card } from "./bridge.ts";

// Pure rules for the start cards. The limits match desktop/lib/cards-file.mjs (the main process checks again before it writes).
export const MAX_CARDS = 50, SHOWN = 6;
const LIMITS = { title: [1, 40], note: [0, 80], text: [1, 4000], profile: [0, 64] } as const;
const NAMES = { title: "제목", note: "설명", text: "보낼 글", profile: "프로파일" } as const;
export const emptyCard = (profile = ""): Card => ({ title: "", note: "", text: "", profile });

/** The reason a value is not a list of start cards, or null. */
export function checkCards(v: unknown): string | null {
  if (!Array.isArray(v)) return "카드 목록이 배열이 아닙니다.";
  if (v.length > MAX_CARDS) return `카드는 ${MAX_CARDS}장까지입니다.`;
  for (const [i, c] of v.entries()) {
    const at = `${i + 1}번째 카드`;
    if (typeof c !== "object" || c === null || Array.isArray(c)) return `${at}가 객체가 아닙니다.`;
    for (const k of Object.keys(c)) if (!Object.hasOwn(LIMITS, k)) return `${at}에 모르는 항목(${k})이 있습니다.`;
    for (const [k, [min, max]] of Object.entries(LIMITS)) {
      const s = (c as Record<string, unknown>)[k];
      if (typeof s !== "string") return `${at}의 ${NAMES[k as keyof typeof NAMES]}이(가) 글이 아닙니다.`;
      if (s.length < min || s.length > max) return `${at}의 ${NAMES[k as keyof typeof NAMES]}은(는) ${min === 0 ? `${max}자 이하` : `${min}~${max}자`}여야 합니다.`;
    }
  }
  return null;
}

/** Cards for the empty chat: those for every profile or this one, in stored order, at most six. */
export const visibleCards = (cards: Card[], profile: string): Card[] => cards.filter((c) => c.profile === "" || c.profile === profile).slice(0, SHOWN);

export function move(cards: Card[], i: number, d: -1 | 1): Card[] {
  const j = i + d;
  if (i < 0 || i >= cards.length || j < 0 || j >= cards.length) return cards;
  const out = cards.slice();
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
}

export function parseImport(text: string): { cards: Card[] } | { error: string } {
  let v: unknown;
  try { v = JSON.parse(text.replace(/^﻿/, "")); } catch { return { error: "JSON 파일이 아닙니다." }; }
  if (typeof v !== "object" || v === null || (v as { version?: unknown }).version !== 1 || !("cards" in v)) return { error: "시작 카드 파일의 모양이 맞지 않습니다." };
  const cards = (v as { cards: unknown }).cards, error = checkCards(cards);
  return error ? { error } : { cards: cards as Card[] };
}

export const exportText = (cards: Card[]): string => JSON.stringify({ version: 1, cards }, null, 2);

/** A card click only fills the input; ask is true when that would replace text already typed. */
export const fill = (current: string, card: Card): { text: string; ask: boolean } => ({ text: card.text, ask: current.trim() !== "" });

/** An IPC failure reads "Error invoking remote method '...': Error: <message>"; the screen shows only the message. */
export const ipcMessage = (e: unknown): string => String((e as { message?: unknown })?.message ?? e).replace(/^Error invoking remote method '[^']*': (?:Error: )?/, "");
