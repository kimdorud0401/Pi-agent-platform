import { acquireLease, releaseLease, renewLease } from "./lease.ts";

export type LeaseHolderOpts = {
  owner: string; ttlMs: number; renewMs: number;
  unref?: boolean; // timers do not keep the process alive
  renew?: typeof renewLease; now?: () => number; // test seams
};

export type LeaseHandle = {
  readonly lost: boolean;
  fresh(): boolean; // not lost, not stopped and still inside ttl - margin: safe to write now
  // Stops renewing and waits for a renew in flight (at most one ttl). False = it hung or the lease is lost: never release it.
  stopRenewing(): Promise<boolean>;
  release(): Promise<void>; // stopRenewing, then give the lease back unless it was lost
};

class HeldLease implements LeaseHandle {
  lost = false;
  lastOk: number;
  renewing?: Promise<void>;
  stopped = false;
  h: LeaseHolder; file: string; onLost: () => void;
  constructor(h: LeaseHolder, file: string, t0: number, onLost: () => void) { this.h = h; this.file = file; this.lastOk = t0; this.onLost = onLost; }

  fresh() { return !this.lost && !this.stopped && !this.h.old(this); }

  async stopRenewing() {
    this.stopped = true;
    this.h.forget(this);
    if (this.lost) return false; // lost: nothing to wait for, never released
    if (!this.renewing) return true;
    let t: NodeJS.Timeout | undefined;
    const waited = await Promise.race([this.renewing.then(() => true), new Promise<boolean>((r) => { t = setTimeout(() => r(false), this.h.o.ttlMs); t.unref(); })]);
    clearTimeout(t);
    return waited;
  }

  async release() {
    // Never overlap renew and release. Lost is re-checked after the wait: a lease lost meanwhile is not released.
    if ((await this.stopRenewing()) && !this.lost) await releaseLease(this.file, this.h.o.owner).catch(() => {});
  }

  renew() {
    if (this.renewing) return;
    const { o } = this.h, now = o.now ?? Date.now;
    const p = (async () => {
      const t0 = now(); // the real expiry is measured from before the call
      try {
        if (await (o.renew ?? renewLease)(this.file, o.owner, o.ttlMs, now)) {
          if (!this.lost) this.lastOk = t0;
        } else this.lose();
      } catch {
        // A throw (an NFS blip) is never success, but not a loss either: lastOk stays, the next tick retries and the fence declares loss before expiry.
      }
    })();
    this.renewing = p;
    void p.finally(() => { if (this.renewing === p) this.renewing = undefined; });
  }

  lose() {
    if (this.lost) return;
    this.lost = true;
    this.stopped = true;
    this.h.forget(this);
    this.onLost();
  }
}

// Keeps leases alive until they are given back. start() runs the renew and fence timers; stop() clears them.
export class LeaseHolder {
  private leases = new Set<HeldLease>();
  private timers: NodeJS.Timeout[] = [];
  private margin: number;
  private now: () => number;

  o: LeaseHolderOpts;
  constructor(o: LeaseHolderOpts) {
    this.o = o;
    this.margin = Math.min(5000, o.ttlMs / 3);
    this.now = o.now ?? Date.now;
  }

  old(l: HeldLease) { return this.now() - l.lastOk >= this.o.ttlMs - this.margin; }
  forget(l: HeldLease) { this.leases.delete(l); }

  start() {
    const renew = setInterval(() => { for (const l of this.leases) l.renew(); }, this.o.renewMs);
    // Hang fence: a renew call stuck on NFS must not let the holder act past the lease.
    const fence = setInterval(() => { for (const l of this.leases) if (this.old(l)) l.lose(); }, Math.min(1000, this.o.renewMs));
    if (this.o.unref) { renew.unref(); fence.unref(); }
    this.timers.push(renew, fence);
  }

  stop() { for (const t of this.timers.splice(0)) clearInterval(t); }

  // null = someone else holds it. onLost runs once, when renewing fails or hangs; the lease is then never released.
  async acquire(file: string, addr: string, onLost: () => void): Promise<LeaseHandle | null> {
    const t0 = this.now(); // the lease starts from before the call
    if (!(await acquireLease(file, this.o.owner, addr, this.o.ttlMs, this.now))) return null;
    const l = new HeldLease(this, file, t0, onLost);
    this.leases.add(l);
    return l;
  }
}
