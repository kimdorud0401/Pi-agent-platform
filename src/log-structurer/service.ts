import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { assertName } from "../shared/names.ts";
import { paths } from "../shared/paths.ts";
import { readLease } from "../shared/lease.ts";
import { LeaseHolder, type LeaseHandle } from "../shared/lease-holder.ts";
import { openLot, peekLot, type LotConfig, type LotWorker } from "./lot.ts";
import { isLot, itemDirs, type Wiki } from "./wiki.ts";
import { loadSystems } from "./store.ts";

export type ServiceConfig = LotConfig & { instanceId: string; wiki: Wiki; scanMs: number; idleScanMs: number; leaseTtlMs: number; renewMs: number; maxLots: number };

type Held = {
  lot: string; file: string; lease: LeaseHandle; dead: boolean; abort: AbortController;
  running?: Promise<void>; worker?: LotWorker; dropP?: Promise<void>;
};

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class Structurer {
  private held_ = new Map<string, Held>();
  private runs = new Set<Promise<void>>();
  private deferUntil = new Map<string, number>(); // 휴면 lot의 다음 확인 시각(cfg.now 기준)
  private badNames = new Set<string>();
  private systemOf: (name: string) => string | null = () => null;
  private ticking?: Promise<void>;
  private timers: NodeJS.Timeout[] = [];
  private stopping = false;
  private p: ReturnType<typeof paths>;

  private cfg: ServiceConfig;
  private leases: LeaseHolder;

  constructor(cfg: ServiceConfig) {
    const c = cfg.collection;
    this.cfg = c ? { ...cfg, log: (o) => cfg.log({ collection: c.name, ...o }) } : cfg; // every log line says which collection it is about
    this.p = paths(cfg.nfsRoot, cfg.logRoot);
    this.leases = new LeaseHolder({ owner: cfg.instanceId, ttlMs: cfg.leaseTtlMs, renewMs: cfg.renewMs });
  }

  private outOf = (item: string) => itemDirs(this.p, item, this.cfg.collection).out;

  get held(): string[] {
    return [...this.held_.keys()];
  }

  async start(): Promise<void> {
    if (isLot(this.cfg.collection)) this.systemOf = await loadSystems(this.p.systemsFile); // 틀리면 기동 실패. systems.json is the lot's, also when it runs with its own guide
    const scan = setInterval(() => void this.tick(), this.cfg.scanMs);
    this.leases.start(); // 갱신과 fence(갱신 호출이 멈춰도 임대가 끝나기 전에 쓰기를 멈춘다)
    // unref하지 않는다: 이 타이머가 프로세스를 살려 둔다. 끝내려면 stop()
    this.timers.push(scan);
    await this.tick();
  }

  tick(): Promise<void> {
    if (this.ticking) return this.ticking;
    const p = this.doTick().finally(() => { if (this.ticking === p) this.ticking = undefined; });
    return (this.ticking = p);
  }

  async idle(): Promise<void> {
    while (this.ticking || this.runs.size) await Promise.allSettled([this.ticking, ...this.runs]);
  }

  async stop(): Promise<void> {
    this.stopping = true;
    for (const t of this.timers.slice(0, 1)) clearInterval(t); // 확인 타이머. 갱신·fence는 마지막에 푼다
    await this.ticking;
    for (const h of this.held_.values()) { h.dead = true; void h.lease.stopRenewing(); h.abort.abort(); }
    await Promise.allSettled([...this.runs]);
    await Promise.all([...this.held_.values()].map((h) => this.drop(h)));
    for (const t of this.timers.splice(0)) clearInterval(t);
    this.leases.stop();
  }

  private async doTick(): Promise<void> {
    try {
      try {
        if (isLot(this.cfg.collection)) this.systemOf = await loadSystems(this.p.systemsFile);
      } catch (e) {
        this.cfg.log({ msg: "systems.json error, keeping previous rules", error: errMsg(e) });
      }
      let names: string[] = [];
      try {
        names = (await readdir(this.cfg.collection?.sourceRoot ?? this.cfg.logRoot, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort();
      } catch (e: any) {
        if (e.code !== "ENOENT") throw e;
        this.cfg.log({ msg: this.cfg.collection ? "collection source not found" : "LOG_ROOT not found" });
      }
      let remaining = 0;
      for (const lot of names) {
        if (this.stopping) return;
        try {
          assertName("lot", lot);
        } catch {
          if (!this.badNames.has(lot)) {
            this.badNames.add(lot);
            this.cfg.log({ lot, msg: "invalid lot name, skipped" });
          }
          continue;
        }
        const have = this.held_.get(lot);
        if (have) {
          this.startRun(have);
          continue;
        }
        try {
          if ((this.deferUntil.get(lot) ?? 0) > this.cfg.now()) continue;
          const file = join(this.outOf(lot), "lease.json");
          if (await readLease(file)) continue; // 남이 맡음
          if (!(await peekLot(this.cfg, lot))) {
            this.deferUntil.set(lot, this.cfg.now() + this.cfg.idleScanMs);
            continue;
          }
          if (this.held_.size >= this.cfg.maxLots) {
            remaining++;
            continue;
          }
          await mkdir(this.outOf(lot), { recursive: true });
          const lease = await this.leases.acquire(file, this.cfg.instanceId, () => this.lose(h));
          if (!lease) continue;
          const h: Held = { lot, file, lease, dead: false, abort: new AbortController() };
          this.held_.set(lot, h);
          try {
            // 갱신은 openLot 동안에도 돈다
            h.worker = await openLot(this.cfg, { wiki: this.cfg.wiki, systemOf: (n) => this.systemOf(n), mayWrite: () => this.mayWrite(h), signal: h.abort.signal }, lot);
          } catch (e) {
            await this.drop(h);
            this.deferUntil.set(lot, this.cfg.now() + this.cfg.idleScanMs); // 계속 실패하는 lot이 매 확인마다 임대 세대를 만들지 않게
            throw e;
          }
          if (h.dead) continue;
          this.startRun(h);
        } catch (e) {
          // 임대 전의 일시적 오류(readLease, peekLot, mkdir)는 미루지 않고 다음 확인에 다시 한다
          this.cfg.log({ lot, msg: "lot failed", error: errMsg(e) });
        }
      }
      if (remaining > 0) this.cfg.log({ msg: "lots left for other instances", remaining });
    } catch (e) {
      this.cfg.log({ msg: "tick failed", error: errMsg(e) });
    }
  }

  private mayWrite(h: Held) {
    return !h.dead && h.lease.fresh();
  }

  private startRun(h: Held) {
    if (h.running || h.dead) return;
    const p = this.runLot(h);
    h.running = p;
    this.runs.add(p);
    void p.finally(() => { h.running = undefined; this.runs.delete(p); });
  }

  private async runLot(h: Held): Promise<void> {
    try {
      for (;;) {
        const r = await h.worker!.pass();
        if (h.dead) return; // 잃었거나 종료 중. stop/lose가 정리한다
        if (r.stopped) return void (await this.drop(h)); // 메모리 상태가 디스크보다 앞설 수 있으니 버리고 다음에 새로 연다
        if (r.dormant) {
          this.deferUntil.set(h.lot, this.cfg.now() + this.cfg.idleScanMs);
          return void (await this.drop(h));
        }
        if (!(r.chunks > 0 && r.backlogBytes > 0 && !r.failed)) return; // 다음 tick까지 쉰다
      }
    } catch (e) {
      if (h.dead) return; // 취소로 끝난 차례
      this.cfg.log({ lot: h.lot, msg: "pass failed", error: errMsg(e) });
      await this.drop(h);
    }
  }

  // 잃은 임대는 반환 없이 내려놓는다
  private lose(h: Held) {
    h.dead = true;
    this.held_.delete(h.lot);
    h.abort.abort();
    this.cfg.log({ lot: h.lot, msg: "lease lost" });
  }

  // 갱신이 끝나기를 기다린 뒤 반환한다(최대 ttl)
  private drop(h: Held): Promise<void> {
    if (h.dropP) return h.dropP;
    h.dead = true;
    h.abort.abort();
    if (this.held_.get(h.lot) === h) this.held_.delete(h.lot);
    return (h.dropP = h.lease.release()); // 잃은 임대는 반환하지 않는다
  }
}
