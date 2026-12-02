import type { Category, Library } from "../shared/library.ts";

type Runner1 = { start(): Promise<void>; stop(): Promise<void> };
export type RunnerConfig = { library: Library; make: (c: Category) => Runner1; scanMs: number; log: (o: Record<string, unknown>) => void };

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
// What a running structurer was made with: a change in any of these restarts it (state.json carries the progress over).
// The built-in lot without a guide, profile or cap does not use its description, so editing it must not restart lot processing.
const sig = (c: Category) => JSON.stringify(c.builtin && !c.guide && c.wikiProfile === undefined && c.wikiMaxConcurrent === undefined ? [c.sourceRoot, c.outRoot] : [c.guide, c.description, c.sourceRoot, c.outRoot, c.wikiProfile, c.wikiMaxConcurrent]);

// One structurer per category with the wiki on; the registry is re-read at every scan, so edits apply without a restart.
export function createLibraryRunner(cfg: RunnerConfig): { start(): Promise<void>; stop(): Promise<void>; running(): string[] } {
  const live = new Map<string, { sig: string; r: Runner1 }>();
  let timer: NodeJS.Timeout | undefined;
  let ticking: Promise<void> | undefined;
  let stopping = false;
  const absent = new Set<string>(); // running categories missing from the previous check

  const halt = (name: string) => {
    const x = live.get(name);
    live.delete(name);
    return x?.r.stop().catch((e) => cfg.log({ msg: "category stop failed", category: name, error: errMsg(e) }));
  };

  async function sync(first = false): Promise<void> {
    let cats: Category[];
    try { cats = await cfg.library.categories(); } catch (e) { cfg.log({ msg: "library unreadable, keeping running categories", error: errMsg(e) }); return; }
    const want = new Map(cats.filter((c) => c.wiki).map((c) => [c.name, c]));
    // A category gone (or switched off) is stopped only when two checks in a row agree: an editor that briefly removes the file or one NFS hiccup must not kill a wiki run.
    const drop = [...live].filter(([n, x]) => {
      if (want.has(n)) { absent.delete(n); return sig(want.get(n)!) !== x.sig; }
      if (!absent.has(n)) { absent.add(n); return false; }
      absent.delete(n);
      return true;
    });
    await Promise.all(drop.map(([n]) => halt(n)));
    for (const [name, c] of want) {
      if (stopping) return;
      if (live.has(name)) continue;
      let r: Runner1 | undefined;
      try { r = cfg.make(c); await r.start(); live.set(name, { sig: sig(c), r }); } catch (e) {
        await r?.stop().catch(() => {});
        // A wrong rules file (systems.json) must not go unnoticed: the lot failing at the first start ends the service, as before the library.
        if (first && c.builtin) { await Promise.all([...live.keys()].map(halt)); throw e; }
        cfg.log({ msg: "category start failed, will retry", category: name, error: errMsg(e) }); // one category must not stop the others
      }
    }
  }
  const tick = (first = false) => (ticking ??= sync(first).finally(() => { ticking = undefined; }));

  return {
    async start() {
      await tick(true);
      if (!stopping) timer = setInterval(() => void tick(), cfg.scanMs); // stop() may have come while the first check ran
    },
    async stop() {
      stopping = true;
      if (timer) clearInterval(timer);
      await ticking;
      await Promise.all([...live.keys()].map(halt));
    },
    running: () => [...live.keys()],
  };
}
