import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { readJson, writeJson } from "../shared/json-file.ts";

// failures: consecutive failed wiki turns for the chunk at `offset`. Older state files also carry `through` and the seq counters; they are ignored.
// stalls/stalledSince: attempts at `offset` that found the model or Pi unavailable (not counted in failures), since when.
// enc/encAt: the file's detected encoding and when it was set (absent until a non-ASCII line or a BOM is seen).
// replaced: the file is a 새 로그 since `at` (ms, when the replacement was noticed), open while `offset` < `size` (its size then; bytes beyond
// are ordinary 증분). pages: wiki-relative page path -> content hash, saved just before one of its turns is sent and dropped once that turn
// was compared (in state.json, so a crash or a lease takeover mid-turn is still compared). own: pages its own turns created, never compared.
export type FileState = { offset: number; lines: number; size: number; mtimeMs: number; headLen: number; headHash: string; failures?: number; stalls?: number; stalledSince?: number; shrunkSize?: number; shrunkAt?: number; enc?: string; encAt?: number; replaced?: Replaced };
export type Replaced = { at: number; size: number; pages?: Record<string, string>; own?: string[] };
// 교체 경고: at = ISO time the replacement was noticed, file = the log (item-relative name), pages = pages of before the replacement that changed or disappeared.
export type ReplaceWarning = { at: string; file: string; pages: string[] };
export const MAX_WARNINGS = 5;
// unprocessed: chunks given up after repeated failures (admin screen). replaceWarnings: the latest MAX_WARNINGS 교체 경고, oldest first; never cleared.
// Keys of files are file names.
export type LotState = { version: 1; lastChangeAt: number; unprocessed?: number; replaceWarnings?: ReplaceWarning[]; files: Record<string, FileState> };

export const newFile = (): FileState => ({ offset: 0, lines: 0, size: 0, mtimeMs: 0, headLen: 0, headHash: "" });
// files has no prototype: a log named "__proto__" or "constructor" is an ordinary key, not an inherited property.
const fileMap = (from?: Record<string, FileState>): Record<string, FileState> => Object.assign(Object.create(null), from);
export const newState = (now: number): LotState => ({ version: 1, lastChangeAt: now, files: fileMap() });

export async function loadState(dir: string): Promise<LotState | null> {
  const s = await readJson<LotState>(join(dir, "state.json"));
  if (s !== null && s.version !== 1) throw new Error(`state.json version ${String(s.version)} 지원 안 함`);
  if (s) s.files = fileMap(s.files);
  // replaceWarnings may be edited by hand (the runbook says how to clear it): anything but a list of well-formed warnings counts as none.
  if (s && s.replaceWarnings !== undefined) {
    const ok = Array.isArray(s.replaceWarnings) ? s.replaceWarnings.filter((w) => typeof w?.at === "string" && typeof w?.file === "string" && Array.isArray(w?.pages)) : [];
    if (ok.length) s.replaceWarnings = ok.map((w) => ({ ...w, pages: w.pages.filter((p) => typeof p === "string") }));
    else delete s.replaceWarnings;
  }
  return s;
}

export function saveState(dir: string, s: LotState): Promise<void> {
  return writeJson(join(dir, "state.json"), s);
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
