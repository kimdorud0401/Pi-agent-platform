import { appendFile, mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { paths } from "../shared/paths.ts";
import { scanWiki } from "../shared/wiki.ts";
import { loadState, newFile, newState, saveState } from "./store.ts";
import { HEAD_BYTES, headHash, LINE_BYTES, readChunk } from "./tail.ts";
import { WikiStall, wikiDir, wikiPrompt, type Wiki, type WikiRun } from "./wiki.ts";

export type LotConfig = {
  nfsRoot: string; logRoot: string; chunkChars: number; encoding: string;
  passBudgetMs: number; tailSettleMs: number; idleStopMs: number; now: () => number; log: (o: Record<string, unknown>) => void;
};
export type LotDeps = { wiki: Wiki; systemOf: (name: string) => string | null; mayWrite: () => boolean; signal?: AbortSignal };
// failed: a wiki turn failed (or Pi could not be prepared); the service waits for the next scan before trying again.
export type PassResult = { chunks: number; backlogBytes: number; failed: boolean; stopped: boolean; dormant: boolean };
export type LotWorker = { pass(): Promise<PassResult> };

export const MAX_FAILURES = 3; // same chunk, consecutive passes: then it is logged 미처리 and skipped
// A chunk stalled (model or Pi unavailable) this long and this often counts as failed again, so a chunk that always gets 5xx still ends.
export const STALL_MAX_MS = 24 * 3_600_000;
export const STALL_MAX_ATTEMPTS = 20;
const MAX_PAGES = 200;
const MAX_PAGE_BYTES = 64 * 1024;
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Seen = Map<string, { size: number; mtimeMs: number }>;

// The service's own processing record in the wiki; the agent is told not to edit it.
async function logLine(dir: string, line: string): Promise<void> {
  const file = join(dir, "log.md");
  await writeFile(file, "# 처리 기록\n\n", { flag: "wx" }).catch((e) => { if (e.code !== "EEXIST") throw e; });
  await appendFile(file, line + "\n");
}

// lot 로그 폴더의 일반 파일(이름순). 폴더가 없으면 빈 목록
async function listFiles(dir: string): Promise<Seen> {
  let names: string[];
  try {
    names = (await readdir(dir)).sort();
  } catch (e: any) {
    if (e.code === "ENOENT") return new Map();
    throw e;
  }
  const m: Seen = new Map();
  for (const n of names) {
    try {
      const s = await stat(join(dir, n));
      if (s.isFile()) m.set(n, { size: s.size, mtimeMs: s.mtimeMs });
    } catch (e: any) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  return m;
}

export async function openLot(cfg: LotConfig, deps: LotDeps, lot: string): Promise<LotWorker> {
  const p = paths(cfg.nfsRoot, cfg.logRoot);
  const out = p.lotOut(lot);
  const logs = p.lotLogs(lot);
  const wiki = wikiDir(out);
  await mkdir(wiki, { recursive: true });
  const loaded = await loadState(out);
  const state = loaded ?? newState(cfg.now());
  let dirty = loaded === null; // 상태 파일이 없던 lot은 첫 차례에 기록해 peekLot이 계속 true가 되지 않게 한다
  let lagSince: number | null = null;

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
      present = await listFiles(logs);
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
          state.files[name] = { ...newFile(), size: st.size, mtimeMs: st.mtimeMs };
          dirty = true; // 크기·mtime이 그대로여도 상태를 저장해야 한다
        } else {
          f.size = st.size;
          f.mtimeMs = st.mtimeMs;
        }
      }
      if (dirty) {
        if (!deps.mayWrite()) return result(true); // 임대를 잃은 일꾼은 더 쓰지 않는다. 메모리 상태는 버려진다
        await saveState(out, state);
        dirty = false;
      }

      if (backlog() > 0 && lagSince === null) lagSince = start;

      // 2. 묶음 처리: 파일마다 한 묶음씩 돌아가며, 한 바퀴마다 예산을 본다. Pi는 첫 묶음에서 띄우고 차례가 끝나면 끈다
      let run: WikiRun | undefined;
      try {
        outer: for (;;) {
          let did = false;
          for (const name of present.keys()) {
            const f = state.files[name];
            if (f.size <= f.offset) continue;
            const abs = join(logs, name);
            const gone = (e: any) => {
              if (e.code === "ENOENT") return null; // 확인 뒤 사라진 파일은 다음 차례에
              throw e;
            };
            const chunk = await readChunk(abs, f.offset, f.lines, { rangeBytes: cfg.chunkChars, lineBytes: LINE_BYTES, encodings: [cfg.encoding], enc: cfg.encoding, flushTail: cfg.now() - f.mtimeMs >= cfg.tailSettleMs }).catch(gone);
            if (!chunk) continue; // 끝나지 않은 줄
            // 앞부분 해시는 Pi 호출 전에 잡는다. 호출 중에 바뀐 파일은 다음 차례의 비교가 교체로 잡는다.
            // 이미 처리한 앞부분이 벌써 바뀌었으면(이 차례의 앞 묶음 처리 중 교체) 이 파일은 다음 차례에 맡긴다
            let newHead = {};
            if (f.headLen < HEAD_BYTES) {
              if (f.headLen > 0 && (await headHash(abs, f.headLen).catch(gone)) !== f.headHash) continue;
              const len = Math.min(HEAD_BYTES, chunk.end);
              const h = await headHash(abs, len).catch(gone);
              if (h === null) continue;
              newHead = { headLen: len, headHash: h };
            }
            if (!run) {
              try {
                run = await deps.wiki.open(lot, deps.signal);
              } catch (e) {
                // 프로파일·실행 폴더 문제: 묶음 탓이 아니므로 세지 않고 다음 확인에 다시 한다
                if (!deps.mayWrite()) return result(true);
                failed = true;
                cfg.log({ lot, msg: "wiki unavailable", error: errMsg(e) });
                break outer;
              }
            }
            const last = chunk.firstLine + chunk.lines.length - 1;
            const pages = (await scanWiki(wiki)).pages.map((x) => x.path);
            let error: unknown = null;
            try {
              await run.send(wikiPrompt({ lot, file: name, logDir: logs, system: deps.systemOf(name), chunk, pages }));
            } catch (e) {
              error = e ?? new Error("wiki turn failed");
            }
            if (!deps.mayWrite()) return result(true); // 임대 상실·종료로 끊긴 차례는 실패로 세지 않는다
            if (error instanceof WikiStall) {
              // 모델·Pi를 쓸 수 없음: 묶음 탓이 아니므로 세지 않고 다음 확인에 다시. 같은 위치에서 너무 오래 멈추면 실패로 센다
              f.stalledSince ??= cfg.now();
              f.stalls = (f.stalls ?? 0) + 1;
              if (f.stalls < STALL_MAX_ATTEMPTS || cfg.now() - f.stalledSince < STALL_MAX_MS) {
                failed = true;
                cfg.log({ lot, file: name, lines: [chunk.firstLine, last], stalls: f.stalls, msg: "stalled", error: errMsg(error) });
                await saveState(out, state);
                break outer;
              }
            }
            if (error !== null) {
              failed = true;
              f.failures = (f.failures ?? 0) + 1;
              cfg.log({ lot, file: name, lines: [chunk.firstLine, last], failures: f.failures, msg: "wiki turn failed", error: errMsg(error) });
              if (f.failures < MAX_FAILURES) {
                await saveState(out, state);
                break outer;
              }
              state.unprocessed = (state.unprocessed ?? 0) + 1;
            }
            await logLine(wiki, `- ${new Date(cfg.now()).toISOString()} ${name} ${chunk.firstLine}-${last} ${error === null ? "ok" : "미처리"}`);
            Object.assign(f, newHead);
            f.offset = chunk.end;
            f.lines += chunk.lines.length;
            delete f.failures;
            delete f.stalls;
            delete f.stalledSince;
            await saveState(out, state);
            chunks++;
            did = true;
            if (error !== null) break outer;
          }
          if (!did || cfg.now() - start >= cfg.passBudgetMs) break;
        }
      } finally {
        await run?.close();
      }

      // 3. 위키 검사: 경고만, 지우지 않는다
      if (run) {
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
  const p = paths(cfg.nfsRoot, cfg.logRoot);
  const state = await loadState(p.lotOut(lot));
  if (state === null) return true;
  if (cfg.now() - state.lastChangeAt < cfg.idleStopMs) return true;
  for (const [name, st] of await listFiles(p.lotLogs(lot))) {
    const f = state.files[name];
    if (!f || st.size !== f.size || st.mtimeMs !== f.mtimeMs || st.size > f.offset) return true;
  }
  return false;
}
