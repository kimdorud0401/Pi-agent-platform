import type { Category, Library } from "../shared/library.ts";

type Runner1 = { start(): Promise<void>; stop(): Promise<void> };
export type RunnerConfig = { library: Library; make: (c: Category) => Runner1; scanMs: number; log: (o: Record<string, unknown>) => void };

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
// What a running structurer was made with: a change in any of these restarts it (state.json carries the progress over).
const sig = (c: Category) => JSON.stringify([c.wiki, c.guide, c.description, c.sourceRoot, c.outRoot]);

// One structurer per category with the wiki on; the registry is re-read at every scan, so edits apply without a restart.
export function createLibraryRunner(cfg: RunnerConfig): { start(): Promise<void>; stop(): Promise<void>; running(): string[] } {
  const live = new Map<string, { sig: string; r: Runner1 }>();
  let timer: NodeJS.Timeout | undefined;
  let ticking: Promise<void> | undefined;
  let stopping = false;

  const halt = (name: string) => {
    const x = live.get(name);
    live.delete(name);
    return x?.r.stop().catch((e) => cfg.log({ msg: "category stop failed", category: name, error: errMsg(e) }));
  };

  async function sync(): Promise<void> {
    let cats: Category[];
    try { cats = await cfg.library.categories(); } catch (e) { cfg.log({ msg: "library unreadable, keeping running categories", error: errMsg(e) }); return; }
    const want = new Map(cats.filter((c) => c.wiki).map((c) => [c.name, c]));
    await Promise.all([...live].filter(([n, x]) => !want.has(n) || sig(want.get(n)!) !== x.sig).map(([n]) => halt(n)));
    for (const [name, c] of want) {
      if (stopping) return;
      if (live.has(name)) continue;
      const r = cfg.make(c);
      try { await r.start(); live.set(name, { sig: sig(c), r }); } catch (e) {
        cfg.log({ msg: "category start failed, will retry", category: name, error: errMsg(e) }); // one category must not stop the others
        await r.stop().catch(() => {});
      }
    }
  }
  const tick = () => (ticking ??= sync().finally(() => { ticking = undefined; }));

  return {
    async start() {
      await tick();
      timer = setInterval(() => void tick(), cfg.scanMs);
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
