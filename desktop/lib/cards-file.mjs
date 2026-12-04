import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

/** @typedef {{ title: string, note: string, text: string, profile: string }} Card */

const LIMITS = { title: [1, 40], note: [0, 80], text: [1, 4000], profile: [0, 64] };
const MAX_CARDS = 50;

/**
 * The reason a value is not a list of start cards, or null when it is one.
 * @param {unknown} v
 * @returns {string | null}
 */
export function checkCards(v) {
  if (!Array.isArray(v)) return "카드 목록이 배열이 아닙니다.";
  if (v.length > MAX_CARDS) return `카드는 ${MAX_CARDS}장까지입니다.`;
  for (const [i, c] of v.entries()) {
    const at = `${i + 1}번째 카드`;
    if (typeof c !== "object" || c === null || Array.isArray(c)) return `${at}가 객체가 아닙니다.`;
    for (const k of Object.keys(c)) if (!Object.hasOwn(LIMITS, k)) return `${at}에 모르는 항목(${k})이 있습니다.`;
    for (const [k, [min, max]] of Object.entries(LIMITS)) {
      const s = /** @type {Record<string, unknown>} */ (c)[k];
      if (typeof s !== "string") return `${at}의 ${k}이(가) 글이 아닙니다.`;
      if (s.length < min || s.length > max) return `${at}의 ${k}은(는) ${min === 0 ? `${max}자 이하` : `${min}~${max}자`}여야 합니다.`;
    }
  }
  return null;
}

/**
 * The start cards of the file; a missing file is no cards, an unreadable or malformed one is no cards plus the reason. Reading never changes the file.
 * @param {string} file
 * @returns {{ cards: Card[], error?: string }}
 */
export function readCards(file) {
  let text;
  try { text = readFileSync(file, "utf8"); }
  catch (e) { return e?.code === "ENOENT" ? { cards: [] } : { cards: [], error: `시작 카드 파일을 읽을 수 없습니다(${e?.code ?? e?.message ?? e}).` }; }
  let v;
  try { v = JSON.parse(text.replace(/^﻿/, "")); }
  catch { return { cards: [], error: "시작 카드 파일이 JSON이 아닙니다." }; }
  if (typeof v !== "object" || v === null || v.version !== 1 || !("cards" in v)) return { cards: [], error: "시작 카드 파일의 모양이 맞지 않습니다." };
  const error = checkCards(v.cards);
  return error ? { cards: [], error } : { cards: v.cards };
}

/**
 * Writes the cards through a temporary file and a rename. Throws the reason when they do not pass checkCards.
 * @param {string} file
 * @param {Card[]} cards
 */
export function writeCards(file, cards) {
  const error = checkCards(cards);
  if (error) throw new Error(error);
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    writeFileSync(tmp, JSON.stringify({ version: 1, cards }, null, 2));
    renameSync(tmp, file);
  } catch (e) { rmSync(tmp, { force: true }); throw e; }
}
