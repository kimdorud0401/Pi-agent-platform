import { mkdir, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { paths } from "../shared/paths.ts";
import { ModelFormatError, ModelUnavailableError, type Kind, type Model } from "./model.ts";
import { appendEntries, loadState, newFile, newState, readSummaryBody, repairIndex, saveState, writeSummary, type Entry } from "./store.ts";
import { HEAD_BYTES, headHash, readChunk } from "./tail.ts";

export type LotConfig = {
  nfsRoot: string; logRoot: string; chunkChars: number; encoding: string; summaryCapBytes: number;
  passBudgetMs: number; tailSettleMs: number; idleStopMs: number; now: () => number; log: (o: Record<string, unknown>) => void;
};
export type LotDeps = { model: Model; systemOf: (name: string) => string | null; mayWrite: () => boolean; signal?: AbortSignal };
export type PassResult = { chunks: number; entries: number; backlogBytes: number; modelDown: boolean; stopped: boolean; dormant: boolean };
export type LotWorker = { pass(): Promise<PassResult> };

type Seen = Map<string, { size: number; mtimeMs: number }>;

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
  await mkdir(out, { recursive: true });
  const loaded = await loadState(out);
  const state = loaded ?? newState(cfg.now());
  let pending = await repairIndex(out, state); // seq > summarySeq인 항목
  let dirty = loaded === null; // 상태 파일이 없던 lot은 첫 차례에 기록해 peekLot이 계속 true가 되지 않게 한다
  let lagSince: number | null = null;

  return {
    async pass() {
      const start = cfg.now();
      let chunks = 0;
      let entriesN = 0;
      let modelDown = false;
      let present: Seen = new Map();
      const backlog = () => {
        let n = 0;
        for (const name of present.keys()) n += Math.max(0, state.files[name].size - state.files[name].offset);
        return n;
      };
      const result = (stopped: boolean, dormant = false): PassResult => ({ chunks, entries: entriesN, backlogBytes: backlog(), modelDown, stopped, dormant });

      // 1. 확인
      present = await listFiles(logs);
      const replaced: string[] = [];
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
          replaced.push(name);
          dirty = true; // 크기·mtime이 그대로여도 상태 저장과 repairIndex가 돌아야 한다
        } else {
          f.size = st.size;
          f.mtimeMs = st.mtimeMs;
        }
      }
      if (dirty) {
        if (!deps.mayWrite()) return result(true); // 임대를 잃은 일꾼은 더 쓰지 않는다. 메모리 상태는 버려진다
        await saveState(out, state);
        dirty = false;
        if (replaced.length > 0) pending = await repairIndex(out, state);
      }

      if (backlog() > 0 && lagSince === null) lagSince = start;

      // 2. 묶음 처리: 파일마다 한 묶음씩 돌아가며, 한 바퀴마다 예산을 본다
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
          const chunk = await readChunk(abs, f.offset, f.lines, { chunkChars: cfg.chunkChars, encoding: cfg.encoding, flushTail: cfg.now() - f.mtimeMs >= cfg.tailSettleMs }).catch(gone);
          if (!chunk) continue; // 끝나지 않은 줄
          // 앞부분 해시는 모델 호출 전에 잡는다. 호출 중에 바뀐 파일은 다음 차례의 비교가 교체로 잡는다.
          // 이미 처리한 앞부분이 벌써 바뀌었으면(이 차례의 앞 묶음 처리 중 교체) 이 파일은 다음 차례에 맡긴다
          let newHead = {};
          if (f.headLen < HEAD_BYTES) {
            if (f.headLen > 0 && (await headHash(abs, f.headLen).catch(gone)) !== f.headHash) continue;
            const len = Math.min(HEAD_BYTES, chunk.end);
            const h = await headHash(abs, len).catch(gone);
            if (h === null) continue;
            newHead = { headLen: len, headHash: h };
          }
          const system = deps.systemOf(name);
          let raws;
          try {
            raws = await deps.model.index({ file: name, system, summary: await readSummaryBody(out), chunk }, deps.signal);
          } catch (e) {
            if (e instanceof ModelUnavailableError) {
              modelDown = true;
              cfg.log({ lot, file: name, msg: "model unavailable" });
              break outer;
            }
            if (!(e instanceof ModelFormatError)) throw e;
            raws = null;
          }
          if (!deps.mayWrite()) return result(true);
          const make = (r: { time: string | null; kind: Kind; text: string; lines: [number, number]; system?: string }): Entry => ({
            seq: state.nextSeq++,
            time: r.time,
            system: system ?? r.system ?? "unknown",
            ...(system === null ? { systemGuessed: true as const } : {}),
            kind: r.kind,
            text: r.text,
            file: abs,
            lines: r.lines,
            chunk: [chunk.start, chunk.end],
          });
          const list = raws
            ? raws.map(make)
            : [make({ time: null, kind: "unprocessed", text: "모델 응답 형식 오류", lines: [chunk.firstLine, chunk.firstLine + chunk.lines.length - 1] })];
          await appendEntries(out, list); // 색인 먼저, 그 다음 상태
          Object.assign(f, newHead);
          f.offset = chunk.end;
          f.lines += chunk.lines.length;
          f.through = list.map((e) => e.time).reverse().find((t) => t !== null) ?? new Date(f.mtimeMs).toISOString();
          await saveState(out, state);
          pending.push(...list);
          entriesN += list.length;
          chunks++;
          did = true;
        }
        if (!did || cfg.now() - start >= cfg.passBudgetMs) break;
      }

      // 3. 요약 (결정 5): seq > summarySeq인 항목을 JSON 글자 수 chunkChars 이하로 나누어 순서대로
      if (pending.length > 0 && !modelDown) {
        const batches: Entry[][] = [];
        let cur: Entry[] = [];
        let size = 0;
        for (const e of pending) {
          const n = JSON.stringify(e).length;
          if (cur.length > 0 && size + n > cfg.chunkChars) {
            batches.push(cur);
            cur = [];
            size = 0;
          }
          cur.push(e);
          size += n;
        }
        batches.push(cur);
        const head = () =>
          "반영 시각: " +
          Object.keys(state.files).sort().filter((n) => state.files[n].offset > 0)
            .map((n) => `${n}=${state.files[n].through ?? new Date(state.files[n].mtimeMs).toISOString()}`).join(", ");
        for (const b of batches) {
          try {
            const text = await deps.model.summarize({ previous: await readSummaryBody(out), entries: b, maxBytes: cfg.summaryCapBytes }, deps.signal);
            if (!deps.mayWrite()) return result(true);
            if (await writeSummary(out, head(), text, cfg.summaryCapBytes)) cfg.log({ lot, msg: "summary truncated" });
            state.summarySeq = b[b.length - 1].seq;
            await saveState(out, state);
            pending = pending.filter((e) => e.seq > state.summarySeq);
          } catch (e) {
            cfg.log({ lot, msg: "summary failed", error: e instanceof Error ? e.message : String(e) });
            break;
          }
        }
      }

      // 4. 지연 로그
      const now = cfg.now();
      const bl = backlog();
      cfg.log({ lot, chunks, entries: entriesN, backlogBytes: bl, lagMs: lagSince === null ? 0 : now - lagSince, ms: now - start });
      if (bl === 0 && lagSince !== null) {
        cfg.log({ lot, msg: "caught up" });
        lagSince = null;
      }
      return result(false, bl === 0 && state.summarySeq >= state.nextSeq - 1 && now - state.lastChangeAt >= cfg.idleStopMs);
    },
  };
}

// 읽기 전용. 할 일이 있으면 true
export async function peekLot(cfg: LotConfig, lot: string): Promise<boolean> {
  const p = paths(cfg.nfsRoot, cfg.logRoot);
  const state = await loadState(p.lotOut(lot));
  if (state === null) return true;
  if (state.summarySeq < state.nextSeq - 1 || cfg.now() - state.lastChangeAt < cfg.idleStopMs) return true;
  for (const [name, st] of await listFiles(p.lotLogs(lot))) {
    const f = state.files[name];
    if (!f || st.size !== f.size || st.mtimeMs !== f.mtimeMs || st.size > f.offset) return true;
  }
  return false;
}
