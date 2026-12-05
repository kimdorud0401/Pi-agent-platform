import { createHash } from "node:crypto";
import { appendFile, lstat, mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import { writeText } from "../shared/json-file.ts";
import { basename, join } from "node:path";
import { listLogFiles } from "../shared/log-files.ts";
import { paths } from "../shared/paths.ts";
import { scanWiki } from "../shared/wiki.ts";
import { pageHead, pageTitle } from "../shared/wiki-head.ts";
import { crossTimeline, rangeMap } from "./range-map.ts";
import { loadState, MAX_WARNINGS, newFile, newState, saveState, type FileState, type Replaced, type ReplaceWarning } from "./store.ts";
import { HEAD_BYTES, headHash, LINE_BYTES, readChunk, type Chunk } from "./tail.ts";
import { FOLDERS, WARN_BEGIN, WARN_END, SubscriptionProfileError, WikiStall, folderOf, folderSeg, isLot, itemDirs, replaceMarker, replaceNote, wikiDir, wikiPrompt, type RangeInfo, type Wiki, type WikiRun } from "./wiki.ts";

// A group of items (lot: one folder per lot) with its own source and output parents; absent = the lot paths.
export type Collection = { name: string; sourceRoot: string; outRoot: string; description?: string; guide?: string; wikiProfile?: string; wikiMaxConcurrent?: number };
export type LotConfig = {
  nfsRoot: string; logRoot: string; rangeBytes: number; encodings: string[]; // rangeBytes: raw bytes per turn; encodings: candidates, in order
  passBudgetMs: number; tailSettleMs: number; idleStopMs: number; now: () => number; log: (o: Record<string, unknown>) => void;
  collection?: Collection;
};
export type LotDeps = { wiki: Wiki; systemOf: (name: string) => string | null; mayWrite: () => boolean; signal?: AbortSignal };
// failed: a wiki turn failed (or Pi could not be prepared); the service waits for the next scan before trying again. chunks: turns.
export type PassResult = { chunks: number; backlogBytes: number; failed: boolean; stopped: boolean; dormant: boolean };
export type LotWorker = { pass(): Promise<PassResult> };

export const MAX_FAILURES = 3; // same file, consecutive failed turns: once it was sent alone, its range is logged 미처리 and skipped
export const MAX_TURN_FILES = 16; // files per turn; more take turns in rotation
// A range stalled (model or Pi unavailable) this long and this often counts as failed again, so a chunk that always gets 5xx still ends.
export const STALL_MAX_MS = 24 * 3_600_000;
export const STALL_MAX_ATTEMPTS = 20;
const MAX_PAGES = 200;
const MAX_PAGE_BYTES = 64 * 1024;
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Seen = Map<string, { size: number; mtimeMs: number }>;
const dirOf = (name: string) => folderOf(name)?.dir ?? ""; // "" = the item folder itself

// wiki/folders.md, the service's own page like log.md: which log subfolder each wiki/folders/<seg>/ belongs to.
async function writeFolders(wiki: string, names: string[]): Promise<void> {
  const dirs = [...new Set(names.map(dirOf))].filter(Boolean).sort();
  const text = (d: string) => d.replace(/[\\[\]]/g, "\\$&"); // the folder name is data: it must not end the link text
  await writeFile(join(wiki, "folders.md"), "# 폴더별 위키\n\n" + dirs.map((d) => `- [${text(d)}](${FOLDERS}/${folderSeg(d)}/index.md)\n`).join(""));
}

const OWN_PAGES = ["index.md", "log.md", "folders.md"]; // written by the service, never by the agent
const INDEX_HEAD_BYTES = 4096;
const MAX_CITE_PAGE_BYTES = 1024 * 1024; // shortcut: larger pages (already over the 64 KB rule) are not checked
async function headOf(file: string): Promise<string> {
  const fh = await open(file, "r");
  try {
    const buf = Buffer.alloc(INDEX_HEAD_BYTES);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead).toString("utf8");
  } finally { await fh.close(); }
}
// The service's index.md of one wiki folder (dir: that folder; pages: relative to it, folders/ already left out; top: the item's wiki/).
// Titles and descriptions come from pages written from logs: one line, cut, and they cannot end the link text (as in writeFolders).
export async function writeIndex(dir: string, pages: string[], top: boolean): Promise<void> {
  const clean = (s: string, n: number) => {
    const t = [...s.replace(/[\u0000-\u001f\u0080-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim()];
    return (t.length > n ? t.slice(0, n - 1).join("") + "…" : t.join("")).replace(/[\\[\]]/g, "\\$&");
  };
  const entry = async (p: string) => {
    const text = await headOf(join(dir, ...p.split("/"))).catch(() => "");
    const d = pageHead(text).head.description?.trim();
    return `- [${clean(pageTitle(text, p), 120)}](${p})${d ? ` — ${clean(d, 200)}` : ""}`;
  };
  const groups = new Map<string, string[]>(); // "" = the folder's own pages, first
  for (const p of pages.filter((x) => !OWN_PAGES.includes(x)).sort()) {
    const g = p.includes("/") ? p.slice(0, p.indexOf("/")) : "";
    groups.set(g, [...(groups.get(g) ?? []), await entry(p)]);
  }
  const tail = [top && pages.includes("folders.md") && "- [폴더별 위키](folders.md)", pages.includes("log.md") && "- [처리 기록](log.md)"].filter(Boolean);
  const blocks = [...groups.keys()].sort().map((g) => (g ? `## ${g}\n\n` : "") + groups.get(g)!.join("\n"));
  await writeText(join(dir, "index.md"), ["# 목차", ...blocks, ...(tail.length ? [tail.join("\n")] : [])].join("\n\n") + "\n");
}

// The "자세히:"/"훑음:" lines of the answer, for one file (name: path below the item folder, "sub/a.log"): only a-b numbers after its name and inside its range, 20 per kind.
// Rebuilt from numbers, so nothing the agent wrote is copied into log.md.
export function report(answer: string, name: string, names: string[], first: number, last: number): string {
  const out: string[] = [];
  const isName = (t: string, i: number) => i === 0 || !/[\w./-]/.test(t[i - 1]); // "/": a.log is not the end of sub/a.log
  for (const kind of ["자세히", "훑음"]) {
    const found: string[] = [];
    for (const line of answer.split("\n")) {
      const k = line.indexOf(kind + ":");
      if (k < 0) continue;
      const rest = line.slice(k + kind.length + 1);
      for (let i = rest.indexOf(name); i >= 0; i = rest.indexOf(name, i + 1)) {
        if (!isName(rest, i)) continue;
        let seg = rest.slice(i + name.length);
        for (const other of names) {
          const j = other === name ? -1 : seg.indexOf(other);
          if (j >= 0) seg = seg.slice(0, j);
        }
        for (const m of seg.matchAll(/(\d+)\s*-\s*(\d+)/g)) {
          const a = Number(m[1]), b = Number(m[2]);
          if (first <= a && a <= b && b <= last && found.length < 20) found.push(`${a}-${b}`);
        }
      }
    }
    if (found.length) out.push(`  ${kind}: ${found.join(", ")}`);
  }
  return out.length ? out.join("\n") : "  (보고 없음)";
}

// The service's own processing record in the wiki; the agent is told not to edit it.
async function logLine(dir: string, line: string): Promise<void> {
  const file = join(dir, "log.md");
  await writeFile(file, "# 처리 기록\n\n", { flag: "wx" }).catch((e) => { if (e.code !== "EEXIST") throw e; });
  await appendFile(file, line + "\n");
}

// ---- 교체된 로그 ----
// Outside the comparison: the service's own pages (log.md, folders.md, index.md) and overview.md, which the agent refreshes every turn and the service also edits.
const NOT_COMPARED = ["log.md", "folders.md", "index.md", "overview.md"];
// Only non-blank lines other than the note line (which the agent is told to add to pages of the 이전 로그) count; blank lines, trailing
// whitespace and line endings do not (a quote line is usually set off by blank lines). Nor does the page header: giving an old page one is
// what the agent is told to do.
const pageHash = (text: string, notes: string[]) =>
  createHash("sha256").update(pageHead(text).body.split("\n").map((l) => l.trimEnd()).filter((l) => l !== "" && !notes.includes(l)).join("\n")).digest("hex").slice(0, 16);
// The note in both wordings (로그 for a lot, 자료 for other categories): pages left from either wording, or written by an older build, still compare the same.
const notesOf = (name: string, at: number) => ["로그", "자료"].map((n) => replaceNote(shownOf(name), at, n));
const iso = (ms: number) => new Date(ms).toISOString();
const shownOf = (name: string) => { const d = dirOf(name); return d ? name.slice(d.length + 1) : name; }; // the name the agent sees in its folder
// An open replacement: the 새 로그 up to the size it had when the replacement was noticed is not processed yet.
const isOpen = (f: FileState) => !!f.replaced && f.offset < f.replaced.size;

// The service's block at the top of wiki/overview.md: one line per 교체 경고, page lists cut so the block stays far below the head
// (SUMMARY_MAX_BYTES, 16 KiB) that sessions receive. Names are data: control characters (C0, C1), line and paragraph separators, <, > and `
// cannot end the block or break the line. Cut by code point, so a surrogate pair is never split.
export function warnBlock(list: ReplaceWarning[]): string {
  const clean = (s: string, n: number) => { const t = [...s.replace(/[\u0000-\u001f\u0080-\u009f\u2028\u2029<>`]/g, "_")]; return t.length > n ? t.slice(0, n - 1).join("") + "…" : t.join(""); };
  const entry = (w: ReplaceWarning) =>
    `> - ${w.at.slice(0, 16).replace("T", " ")} UTC ${clean(w.file, 80)}: 바뀐 기존 페이지 ${w.pages.length}개 (${w.pages.slice(0, 3).map((p) => clean(p, 60)).join(", ")}${w.pages.length > 3 ? ` 외 ${w.pages.length - 3}개` : ""})`;
  return [
    WARN_BEGIN,
    `> **교체 경고** (서비스가 쓰는 구역, 최근 ${MAX_WARNINGS}건): 교체된 로그를 정제하는 동안 이전 로그의 위키 페이지가 바뀌었다. 서비스는 되돌리지 않는다.`,
    ...list.slice(-MAX_WARNINGS).map(entry),
    WARN_END,
  ].join("\n") + "\n\n";
}
// overview.md without the service's block (and the blank line after it); text without a block comes back unchanged.
export function stripWarnBlock(text: string): string {
  const ls = text.split("\n");
  const out: string[] = [];
  for (let i = 0; i < ls.length; i++) {
    if (ls[i].trimEnd() !== WARN_BEGIN) { out.push(ls[i]); continue; }
    const e = ls.findIndex((l, j) => j > i && l.trimEnd() === WARN_END);
    if (e < 0) continue; // a begin line alone: dropped
    i = e;
    if (ls[i + 1] === "" && i + 1 < ls.length - 1) i++;
  }
  return out.join("\n");
}
// With no 교체 경고 the block is taken out (the operator deleted replaceWarnings) and overview.md is otherwise left as it is. A missing
// overview.md is not created: a block-only file would hide the older summary.md that sessions fall back to; the next turn that writes
// overview.md gets the block. Written like state.json (temporary file, rename); anything but a regular file (a link, a folder) is left
// alone: false.
async function writeWarnBlock(wiki: string, list: ReplaceWarning[] | undefined): Promise<boolean> {
  const file = join(wiki, "overview.md");
  const st = await lstat(file).catch((e) => { if (e.code === "ENOENT") return null; throw e; });
  if (!st) return true;
  if (!st.isFile()) return false;
  const text = await readFile(file, "utf8");
  const next = (list?.length ? warnBlock(list) : "") + stripWarnBlock(text);
  if (next !== text) await writeText(file, next);
  return true;
}

export async function openLot(cfg: LotConfig, deps: LotDeps, lot: string): Promise<LotWorker> {
  const { out, logs } = itemDirs(paths(cfg.nfsRoot, cfg.logRoot), lot, cfg.collection);
  const wiki = wikiDir(out);
  await mkdir(wiki, { recursive: true });
  const loaded = await loadState(out);
  const state = loaded ?? newState(cfg.now());
  let dirty = loaded === null; // 상태 파일이 없던 lot은 첫 차례에 기록해 peekLot이 계속 true가 되지 않게 한다
  let lagSince: number | null = null;
  let cursor = 0; // rotation when more than MAX_TURN_FILES files have new lines
  let dirTurn = 0; // rotation of the folder a pass starts with, so a busy folder cannot starve the others
  // The block is a notice: an error with overview.md must not undo the turn's bookkeeping (the range would be sent again, uncounted, forever).
  let oddOverview = false; // overview.md is not a regular file: logged once, until it is one again
  let blockSynced = false;
  const warnBlockSafe = () => writeWarnBlock(wiki, state.replaceWarnings).then((ok) => {
    if (!ok && !oddOverview) cfg.log({ lot, msg: "overview.md is not a regular file, block skipped" });
    oddOverview = !ok;
  }, (e) => cfg.log({ lot, msg: "overview block failed", code: e?.code ?? errMsg(e) }));

  // A folder's pages, relative to its wiki: a subfolder's wiki/folders/<seg>/, the item folder's everything but folders/.
  const wikiOf = (dir: string) => (dir ? join(wiki, FOLDERS, folderSeg(dir)) : wiki);
  const scanOf = async (dir: string) => (await scanWiki(wikiOf(dir))).pages.filter((x) => !!dir || !x.path.startsWith(FOLDERS + "/"));
  const pagesOf = async (dir: string) => (await scanOf(dir)).map((x) => x.path);
  // After a successful turn: `name:N` and `name:N-M` in the pages the turn changed (seen: path -> mtime and size before it), for the files of
  // that folder, against the lines refined so far. Only the range is checked, not what the line says. A page with the 교체 note cites the
  // 이전 로그, whose numbers do not fit today's file. The log.md line is built from known names and numbers only.
  const checkCites = async (dir: string, seen: Map<string, string>) => {
    const files = Object.entries(state.files).filter(([n]) => dirOf(n) === dir).map(([n, f]) => ({ name: n, shown: shownOf(n), lines: f.lines }));
    let cites = 0;
    const bad: string[] = [];
    for (const pg of await scanOf(dir)) {
      if (OWN_PAGES.includes(pg.path) || seen.get(pg.path) === `${pg.mtimeMs}:${pg.bytes}` || pg.bytes > MAX_CITE_PAGE_BYTES) continue;
      const text = await readFile(join(wikiOf(dir), ...pg.path.split("/")), "utf8").catch(() => "");
      if (text.includes("교체되어 남아 있지 않다")) continue;
      for (const f of files) {
        for (let i = text.indexOf(f.shown); i >= 0; i = text.indexOf(f.shown, i + 1)) {
          if (i > 0 && /[\w./-]/.test(text[i - 1])) continue; // same name rule as report(): a.log is not the end of sub/a.log
          const re = /:(\d+)(?:-(\d+))?/y;
          re.lastIndex = i + f.shown.length;
          const m = re.exec(text);
          if (!m) continue;
          cites++;
          const a = Number(m[1]), b = m[2] === undefined ? a : Number(m[2]);
          if (a < 1 || b > f.lines) bad.push(`${f.name}:${m[2] === undefined ? a : `${a}-${b}`}`); // printed as numbers: a long digit run comes out short
        }
      }
    }
    cfg.log({ lot, msg: "wiki cites", cites, bad: bad.length });
    if (bad.length) await logLine(wiki, `  근거 확인: 범위 밖 ${bad.length}개 (${bad.slice(0, 10).join(", ")}${bad.length > 10 ? ", …" : ""})`);
  };
  // Like the 교체 경고 block, the index is a service page: an error with it must not undo the turn's bookkeeping.
  const indexSafe = async (dir: string) => {
    try { await writeIndex(wikiOf(dir), await pagesOf(dir), !dir); } catch (e: any) { cfg.log({ lot, msg: "index write failed", code: e?.code ?? errMsg(e) }); }
  };
  const baseOf = (name: string) => { const d = dirOf(name); return d ? `${FOLDERS}/${folderSeg(d)}/` : ""; };
  // The window of one turn of an open replacement: the folder's pages before it (pages: that folder-relative list); keys are wiki-relative.
  const snapshot = async (name: string, rep: Replaced, pages: string[]): Promise<Record<string, string>> => {
    const base = baseOf(name), note = notesOf(name, rep.at);
    const snap: Record<string, string> = Object.create(null);
    for (const p of pages) {
      if (NOT_COMPARED.includes(p) || rep.own?.includes(base + p)) continue;
      const text = await readFile(join(wiki, ...(base + p).split("/")), "utf8").catch(() => null);
      if (text !== null) snap[base + p] = pageHash(text, note);
    }
    return snap;
  };
  // Closes the window: pages that are new since it opened become the replacement's own (the agent goes on writing them in later turns);
  // changed or gone ones make (or grow) the one 교체 경고 of this replacement. Nothing is restored. true: a warning was added or grew.
  const record = async (name: string, rep: Replaced): Promise<boolean> => {
    const snap = rep.pages ?? {};
    delete rep.pages;
    const base = baseOf(name), note = notesOf(name, rep.at);
    const made = (await pagesOf(dirOf(name))).filter((p) => !NOT_COMPARED.includes(p)).map((p) => base + p).filter((p) => !Object.hasOwn(snap, p) && !rep.own?.includes(p));
    if (made.length) rep.own = [...(rep.own ?? []), ...made].sort();
    const changed: string[] = [];
    for (const [p, h] of Object.entries(snap)) {
      const text = await readFile(join(wiki, ...p.split("/")), "utf8").catch(() => null);
      if (text === null || pageHash(text, note) !== h) changed.push(p);
    }
    if (!changed.length) return false;
    const at = iso(rep.at);
    const list = (state.replaceWarnings ??= []);
    let w = list.find((x) => x.at === at && x.file === name);
    if (w && changed.every((p) => w!.pages.includes(p))) return false;
    if (w) w.pages = [...new Set([...w.pages, ...changed])].sort();
    else {
      list.push((w = { at, file: name, pages: changed.sort() }));
      list.splice(0, Math.max(0, list.length - MAX_WARNINGS));
    }
    cfg.log({ lot, file: name, pages: w.pages.length, msg: "replaced log changed old pages" }); // names and contents stay out of the log
    return true;
  };

  return {
    async pass() {
      const start = cfg.now();
      let chunks = 0;
      let failed = false;
      let present: Seen = new Map();
      const backlog = () => {
        let n = 0;
        for (const name of present.keys()) n += Math.max(0, state.files[name].size - state.files[name].offset);
        return n;
      };
      const result = (stopped: boolean, dormant = false): PassResult => ({ chunks, backlogBytes: backlog(), failed, stopped, dormant });

      // 1. 확인
      present = await listLogFiles(logs);
      // A window left open by a turn that never came back (crash, restart, lease taken over): compare it before anything else.
      let warned = false;
      for (const [name, f] of Object.entries(state.files)) {
        if (!f.replaced?.pages) continue;
        warned = (await record(name, f.replaced)) || warned;
        dirty = true;
      }
      const noticed: string[] = []; // files found replaced in this check
      for (const [name, st] of present) {
        let f = state.files[name];
        if (!f) {
          f = state.files[name] = newFile();
          dirty = true;
        }
        const changed = st.size !== f.size || st.mtimeMs !== f.mtimeMs;
        let replace = false;
        if (f.offset > 0) {
          if (st.size < f.offset) {
            // 결정 8: 같은 크기가 확인 주기 이상 유지될 때까지 기다린다(바로 이어진 차례 두 번은 몇 ms 차이일 수 있다)
            if (f.shrunkSize === st.size && f.shrunkAt !== undefined) {
              if (start - f.shrunkAt >= cfg.passBudgetMs) replace = st.size < f.headLen || (await headHash(join(logs, name), f.headLen)) !== f.headHash;
            } else {
              f.shrunkSize = st.size;
              f.shrunkAt = start;
              dirty = true;
            }
          } else {
            if (f.shrunkSize !== undefined) {
              delete f.shrunkSize;
              delete f.shrunkAt;
              dirty = true;
            }
            if (changed) replace = (await headHash(join(logs, name), f.headLen)) !== f.headHash;
          }
        }
        if (changed) {
          state.lastChangeAt = start;
          dirty = true;
        }
        if (replace) {
          cfg.log({ lot, file: name, msg: "file replaced" });
          // 교체된 로그: 처리 위치를 0으로 되돌리면 다시 알아챌 수 없으니 교체 사실을 같은 저장에 남긴다.
          // 앞 교체가 열려 있었으면 이것이 대신한다(턴 사이에는 열린 창이 없어 비교할 것이 없다)
          state.files[name] = { ...newFile(), size: st.size, mtimeMs: st.mtimeMs, replaced: { at: start, size: st.size } };
          noticed.push(name);
          dirty = true; // 크기·mtime이 그대로여도 상태를 저장해야 한다
        } else {
          f.size = st.size;
          f.mtimeMs = st.mtimeMs;
        }
      }
      // A replacement ends when its 새 로그 was processed up to the size it had when noticed (an empty one at once), or when the file is gone.
      for (const [name, f] of Object.entries(state.files)) {
        if (f.replaced && (!present.has(name) || !isOpen(f))) {
          delete f.replaced;
          dirty = true;
        }
      }
      if (dirty) {
        if (!deps.mayWrite()) return result(true); // 임대를 잃은 일꾼은 더 쓰지 않는다. 메모리 상태는 버려진다
        for (const name of noticed) await logLine(wiki, `- ${iso(start)} ${name} 교체됨 (구분 표시: ${replaceMarker(shownOf(name), start)})`);
        await saveState(out, state);
        dirty = false;
      }
      // The block follows state.json also when no turn comes: on a worker's first pass (the operator may have deleted replaceWarnings while
      // the service was stopped) and after a recovery compare.
      if (warned || !blockSynced) {
        if (!deps.mayWrite()) return result(true);
        blockSynced = true;
        await warnBlockSafe();
      }

      if (backlog() > 0 && lagSince === null) lagSince = start;

      // 2. 턴: 새 내용이 있는 파일 전부(최대 16개)를 한 턴에. 실패한 파일이 있으면 그중 첫 파일만 혼자, 몫을 실패 횟수만큼 반씩 줄여서.
      // 한 턴마다 예산을 본다. Pi는 첫 턴에서 띄우고 차례가 끝나면 끈다.
      // 한 턴은 한 폴더의 파일만: 하위 폴더의 위키는 wiki/folders/<seg>/에 따로 쓰고, 폴더가 바뀌면 Pi를 그 폴더로 다시 띄운다(쓰기 범위가 그 폴더뿐).
      let run: WikiRun | undefined;
      let runDir: string | undefined; // the folder `run` was opened for
      let ran = false;
      const idle = new Set<string>(); // folders with nothing to send in this pass (unfinished last line)
      const waiting = new Set<string>(); // files of an open replacement with nothing to send in this pass
      let unitOn: string | undefined; // the unit of the last turn sent
      try {
        for (;;) {
          // A file of an open replacement is a unit of its own that takes turns with the folders: its turns carry only that file, so nothing
          // else writes pages inside its window. Its failures count as usual but do not put it first (the other files would wait on it).
          const solo = (n: string) => isOpen(state.files[n]);
          const unitOf = (n: string) => (solo(n) ? "\0" + n : dirOf(n));
          const pending = [...present.keys()].filter((n) => state.files[n].size > state.files[n].offset && !(solo(n) ? waiting.has(n) : idle.has(dirOf(n))));
          if (!pending.length) break;
          const bad = pending.find((n) => state.files[n].failures && !solo(n));
          const units = [...new Set(pending.map(unitOf))];
          const unit = bad ? unitOf(bad) : unitOn !== undefined && units.includes(unitOn) ? unitOn : units[dirTurn++ % units.length]; // stay on the open unit while it has lines
          const rep = unit.startsWith("\0") ? unit.slice(1) : undefined;
          const dir = rep !== undefined ? dirOf(rep) : unit;
          let names = rep !== undefined ? [rep] : bad ? [bad] : pending.filter((n) => unitOf(n) === dir);
          if (names.length > MAX_TURN_FILES) {
            const s = cursor % names.length;
            names = [...names.slice(s), ...names.slice(0, s)].slice(0, MAX_TURN_FILES);
            cursor = s + MAX_TURN_FILES;
          }
          const one = rep ?? bad;
          let share = Math.max(1, Math.floor((cfg.rangeBytes >> (one ? state.files[one].failures ?? 0 : 0)) / names.length));
          if (rep !== undefined) share = Math.max(1, Math.min(share, state.files[rep].replaced!.size - state.files[rep].offset)); // beyond: ordinary 증분
          const items: { name: string; f: FileState; chunk: Chunk; newHead: Partial<FileState> }[] = [];
          for (const name of names) {
            const f = state.files[name];
            const abs = join(logs, name);
            const gone = (e: any) => {
              if (e.code === "ENOENT") return null; // 확인 뒤 사라진 파일은 다음 차례에
              throw e;
            };
            const chunk = await readChunk(abs, f.offset, f.lines, { rangeBytes: share, lineBytes: LINE_BYTES, encodings: cfg.encodings, enc: f.enc, flushTail: cfg.now() - f.mtimeMs >= cfg.tailSettleMs }).catch(gone);
            if (!chunk) continue; // 끝나지 않은 줄
            // 앞부분 해시는 Pi 호출 전에 잡는다. 호출 중에 바뀐 파일은 다음 차례의 비교가 교체로 잡는다.
            // 이미 처리한 앞부분이 벌써 바뀌었으면(이 차례의 앞 턴 처리 중 교체) 이 파일은 다음 차례에 맡긴다
            let newHead = {};
            if (f.headLen < HEAD_BYTES) {
              if (f.headLen > 0 && (await headHash(abs, f.headLen).catch(gone)) !== f.headHash) continue;
              const len = Math.min(HEAD_BYTES, chunk.end);
              const h = await headHash(abs, len).catch(gone);
              if (h === null) continue;
              newHead = { headLen: len, headHash: h };
            }
            items.push({ name, f, chunk, newHead });
          }
          if (!items.length) {
            if (rep !== undefined) waiting.add(rep); // does not hold up its folder
            else idle.add(dir);
            continue;
          }
          unitOn = unit;
          if (run && runDir !== dir) {
            await run.close();
            run = undefined;
          }
          if (!run) {
            try {
              if (dir) await writeFolders(wiki, Object.keys(state.files));
              run = await deps.wiki.open(lot, deps.signal, cfg.collection, dir ? { dir, seg: folderSeg(dir) } : undefined);
              runDir = dir;
              ran = true;
            } catch (e) {
              // 프로파일·실행 폴더 문제: 범위 탓이 아니므로 세지 않고 다음 확인에 다시 한다
              if (!deps.mayWrite()) return result(true);
              failed = true;
              if (!(e instanceof SubscriptionProfileError)) cfg.log({ lot, ...(cfg.collection?.wikiProfile ? { profile: cfg.collection.wikiProfile } : {}), msg: "wiki unavailable", error: errMsg(e) }); // wiki.ts logs that one, once an hour
              break;
            }
          }
          // 범위 파일: 원래 줄 번호를 붙인 UTF-8 사본. 턴마다 새로 쓴다
          await rm(run.rangeDir, { recursive: true, force: true });
          await mkdir(run.rangeDir, { recursive: true });
          const ranges: RangeInfo[] = [];
          // The agent sees names relative to the folder it may read (a subfolder turn: the bare file name), so folder + name is the file.
          // state.json and log.md keep the item-relative name.
          const shown = (name: string) => (dir ? name.slice(dir.length + 1) : name);
          let fallback = 0, escaped = 0;
          for (const [i, { name, chunk: c }] of items.entries()) {
            const file = join(run.rangeDir, `r${i + 1}.txt`);
            await writeFile(file, c.lines.map((l, j) => `${c.firstLine + j}|${c.notes[j] ? `[${c.notes[j]}]` : ""} ${l}\n`).join(""));
            const notes = [c.fallback && `[enc:…] 다른 인코딩으로 읽은 줄 ${c.fallback}개`, c.escaped && `[bytes] 읽지 못한 바이트를 \\xNN으로 남긴 줄 ${c.escaped}개`].filter((x): x is string => !!x);
            const map = rangeMap(c.lines, c.firstLine, { maxBytes: Math.max(1024, Math.floor(8192 / items.length)), notes });
            ranges.push({ file: shown(name), system: isLot(cfg.collection) ? deps.systemOf(basename(name)) : null, first: c.firstLine, last: c.firstLine + c.lines.length - 1, enc: c.enc, path: file, map });
            fallback += c.fallback;
            escaped += c.escaped;
          }
          const timeline = crossTimeline(items.map(({ name, chunk: c }) => ({ file: shown(name), lines: c.lines, firstLine: c.firstLine })));
          // Only this folder's pages: a subfolder turn sees wiki/folders/<seg>/, an item-folder turn everything but folders/.
          const scanned = await scanOf(dir);
          const pages = scanned.map((x) => x.path);
          const seen = new Map(scanned.map((x) => [x.path, `${x.mtimeMs}:${x.bytes}`])); // what this turn changed, without comparing clocks
          const spans = items.map(({ name }, i) => `${name} ${ranges[i].first}-${ranges[i].last}`);
          // 열린 교체의 턴(늘 혼자): 보내기 바로 전에 페이지를 기억해 state.json에 둔다(창을 연다). 턴이 어떻게 끝나든 바로 비교하고 버린다
          const replaced = rep !== undefined ? state.files[rep].replaced : undefined;
          if (replaced) {
            replaced.pages = await snapshot(rep!, replaced, pages);
            if (!deps.mayWrite()) return result(true);
            await saveState(out, state);
          }
          let error: unknown = null;
          let answer = "";
          try {
            answer = await run.send(wikiPrompt({ lot, logDir: dir ? join(logs, dir) : logs, pages, ranges, timeline, collection: cfg.collection,
              replaced: replaced ? [{ file: shown(rep!), at: replaced.at }] : undefined, warnBlock: !!state.replaceWarnings?.length }), { ranges: spans, fallback, escaped });
          } catch (e) {
            error = e ?? new Error("wiki turn failed");
          }
          if (!deps.mayWrite()) return result(true); // 임대 상실·종료로 끊긴 차례는 실패로 세지 않는다. 열린 창은 다음 확인이 비교한다
          if (replaced) {
            if (error !== null) { await run.close(); run = undefined; } // 실패한 턴의 Pi를 끝낸 뒤 비교한다(실패하면 차례는 여기서 끝난다)
            await record(rep!, replaced); // 창을 닫는다
          }
          await warnBlockSafe(); // 에이전트가 지우거나 고쳤어도 턴마다 맨 위에 다시
          const now = cfg.now();
          if (error instanceof WikiStall) {
            // 모델·Pi를 쓸 수 없음: 범위 탓이 아니므로 세지 않고 다음 확인에 다시. 같은 위치에서 너무 오래 멈추면 실패로 센다
            for (const { f } of items) {
              f.stalledSince ??= now;
              f.stalls = (f.stalls ?? 0) + 1;
            }
            if (!items.some(({ f }) => f.stalls! >= STALL_MAX_ATTEMPTS && now - f.stalledSince! >= STALL_MAX_MS)) {
              failed = true;
              cfg.log({ lot, ranges: spans, stalls: items[0].f.stalls, msg: "stalled", error: errMsg(error) });
              await saveState(out, state);
              await indexSafe(dir);
              break;
            }
          }
          if (error !== null) {
            failed = true;
            for (const { f } of items) f.failures = (f.failures ?? 0) + 1;
            cfg.log({ lot, ranges: spans, failures: items[0].f.failures, msg: "wiki turn failed", error: errMsg(error) });
            // 미처리는 혼자 보낸 파일만: 여럿이 함께 실패하면 다음 턴부터 하나씩 따로 시도한다
            if (items.length > 1 || items[0].f.failures! < MAX_FAILURES) {
              await saveState(out, state);
              await indexSafe(dir);
              break;
            }
            state.unprocessed = (state.unprocessed ?? 0) + 1;
          }
          const at = new Date(now).toISOString();
          for (const { name, f, chunk: c, newHead } of items) {
            const last = c.firstLine + c.lines.length - 1;
            const extra = [c.fallback && `대체 ${c.fallback}줄`, c.escaped && `바이트 ${c.escaped}줄`].filter(Boolean).join(", ");
            await logLine(wiki, `- ${at} ${name} ${c.firstLine}-${last} ${error === null ? "ok" : "미처리"}${extra ? ` (${extra})` : ""}` +
              (error === null ? "\n" + report(answer, shown(name), items.map((x) => shown(x.name)), c.firstLine, last) : ""));
            if (c.enc !== undefined && c.enc !== f.enc) {
              cfg.log({ lot, file: name, msg: "encoding detected", enc: c.enc, ...(f.enc ? { was: f.enc } : {}) });
              f.enc = c.enc;
              f.encAt = now;
            }
            Object.assign(f, newHead);
            f.offset = c.end;
            f.lines += c.lines.length;
            delete f.failures;
            delete f.stalls;
            delete f.stalledSince;
          }
          if (error === null) await checkCites(dir, seen).catch((e) => cfg.log({ lot, msg: "wiki cites failed", code: e?.code ?? errMsg(e) }));
          if (rep !== undefined && !isOpen(state.files[rep])) delete state.files[rep].replaced; // 알아챈 크기까지 정제했다
          await saveState(out, state);
          await indexSafe(dir); // every turn, failed ones too: after its log.md lines, so a new wiki links log.md at once
          chunks++;
          if (error !== null || cfg.now() - start >= cfg.passBudgetMs) break;
        }
      } finally {
        await run?.close();
      }

      // 3. 위키 검사: 경고만, 지우지 않는다
      if (ran) {
        const { pages, other } = await scanWiki(wiki);
        const big = pages.filter((x) => x.bytes > MAX_PAGE_BYTES).map((x) => x.path);
        if (other.length || big.length || pages.length > MAX_PAGES) {
          cfg.log({ lot, msg: "wiki check", pages: pages.length, other: other.slice(0, 20), big: big.slice(0, 20) });
        }
      }

      // 4. 지연 로그
      const now = cfg.now();
      const bl = backlog();
      cfg.log({ lot, chunks, backlogBytes: bl, lagMs: lagSince === null ? 0 : now - lagSince, ms: now - start });
      if (bl === 0 && lagSince !== null) {
        cfg.log({ lot, msg: "caught up" });
        lagSince = null;
      }
      return result(false, bl === 0 && now - state.lastChangeAt >= cfg.idleStopMs);
    },
  };
}

// 읽기 전용. 할 일이 있으면 true
export async function peekLot(cfg: LotConfig, lot: string): Promise<boolean> {
  const { out, logs } = itemDirs(paths(cfg.nfsRoot, cfg.logRoot), lot, cfg.collection);
  const state = await loadState(out);
  if (state === null) return true;
  if (cfg.now() - state.lastChangeAt < cfg.idleStopMs) return true;
  for (const [name, st] of await listLogFiles(logs)) {
    const f = state.files[name];
    if (!f || st.size !== f.size || st.mtimeMs !== f.mtimeMs || st.size > f.offset) return true;
  }
  return false;
}
