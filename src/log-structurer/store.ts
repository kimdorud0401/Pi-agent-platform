import { randomUUID } from "node:crypto";
import { appendFile, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { readJson, writeJson } from "../shared/json-file.ts";
import type { Kind } from "./model.ts";

export type FileState = { offset: number; lines: number; size: number; mtimeMs: number; headLen: number; headHash: string; through: string | null; shrunkSize?: number; shrunkAt?: number };
export type LotState = { version: 1; nextSeq: number; summarySeq: number; lastChangeAt: number; files: Record<string, FileState> }; // 키는 파일 이름
export type Entry = { seq: number; time: string | null; system: string; systemGuessed?: true; kind: Kind; text: string; file: string; lines: [number, number]; chunk: [number, number] };

export const newFile = (): FileState => ({ offset: 0, lines: 0, size: 0, mtimeMs: 0, headLen: 0, headHash: "", through: null });
export const newState = (now: number): LotState => ({ version: 1, nextSeq: 1, summarySeq: 0, lastChangeAt: now, files: {} });

export async function loadState(dir: string): Promise<LotState | null> {
  const s = await readJson<LotState>(join(dir, "state.json"));
  if (s !== null && s.version !== 1) throw new Error(`state.json version ${String(s.version)} 지원 안 함`);
  return s;
}

export function saveState(dir: string, s: LotState): Promise<void> {
  return writeJson(join(dir, "state.json"), s);
}

export async function appendEntries(dir: string, entries: Entry[]): Promise<void> {
  if (entries.length === 0) return;
  await appendFile(join(dir, "index.jsonl"), entries.map((e) => JSON.stringify(e) + "\n").join(""));
}

// Same temp-file-then-rename pattern as writeJson, for text that is not JSON.
async function writeText(file: string, text: string): Promise<void> {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, text);
    await rename(tmp, file);
  } catch (e) {
    await unlink(tmp).catch(() => {});
    throw e;
  }
}

// 결정 4: 줄이 온전하고, 그 파일이 상태에 있고, 처리 위치 안이고, 상태 기록 전 번호가 아닐 때만 남긴다.
function keep(line: string, s: LotState): Entry | null {
  try {
    const e = JSON.parse(line) as Entry;
    const f = s.files[basename(e.file)];
    if (f && e.chunk[1] <= f.offset && e.seq < s.nextSeq) return e;
  } catch {
    // 깨진 줄은 버린다
  }
  return null;
}

export async function repairIndex(dir: string, s: LotState): Promise<Entry[]> {
  const file = join(dir, "index.jsonl");
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (e: any) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
  const rows = text.split("\n").filter((l) => l !== "");
  const kept: { line: string; entry: Entry }[] = [];
  for (const line of rows) {
    const entry = keep(line, s);
    if (entry) kept.push({ line, entry });
  }
  // 끝 줄바꿈이 빠진 줄은 다음 추가와 붙으므로 다시 쓴다
  const dirty = kept.length < rows.length || (text !== "" && !text.endsWith("\n"));
  if (dirty) await writeText(file, kept.map((k) => k.line + "\n").join(""));
  return kept.map((k) => k.entry).filter((e) => e.seq > s.summarySeq);
}

export async function readSummaryBody(dir: string): Promise<string> {
  let text: string;
  try {
    text = await readFile(join(dir, "summary.md"), "utf8");
  } catch (e: any) {
    if (e.code === "ENOENT") return "";
    throw e;
  }
  const i = text.indexOf("\n\n");
  if (i < 0) return "";
  return text.slice(i + 2).replace(/\n$/, "");
}

// 결정 6: 상한은 본문의 UTF-8 바이트에만 건다. 줄 경계에서 자르고, 첫 줄도 안 들어가면 글자 경계에서 자른다.
function capBody(body: string, cap: number): { text: string; cut: boolean } {
  if (Buffer.byteLength(body) <= cap) return { text: body, cut: false };
  const kept: string[] = [];
  let bytes = 0;
  for (const line of body.split("\n")) {
    const add = Buffer.byteLength(line) + (kept.length ? 1 : 0);
    if (bytes + add > cap) break;
    kept.push(line);
    bytes += add;
  }
  if (kept.length > 0) return { text: kept.join("\n"), cut: true };
  let out = "";
  bytes = 0;
  for (const ch of body) {
    const b = Buffer.byteLength(ch);
    if (bytes + b > cap) break;
    out += ch;
    bytes += b;
  }
  return { text: out, cut: true };
}

export async function writeSummary(dir: string, firstLine: string, body: string, capBytes: number): Promise<boolean> {
  const capped = capBody(body, capBytes);
  await writeText(join(dir, "summary.md"), `${firstLine}\n\n${capped.text}\n`);
  return capped.cut;
}

// 결정 12: 규칙이 틀리면 예외. 파일이 없으면 아무 것도 맞지 않는다.
export async function loadSystems(file: string): Promise<(name: string) => string | null> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (e: any) {
    if (e.code === "ENOENT") return () => null;
    throw e;
  }
  const raw: unknown = JSON.parse(text);
  if (!Array.isArray(raw)) throw new Error("systems.json은 배열이어야 한다");
  const rules = raw.map((r) => {
    if (typeof r?.pattern !== "string" || typeof r?.system !== "string") {
      throw new Error("systems.json 규칙마다 pattern과 system은 문자열이어야 한다");
    }
    return { re: new RegExp(r.pattern), system: r.system as string };
  });
  return (name) => rules.find((r) => r.re.test(name))?.system ?? null;
}
