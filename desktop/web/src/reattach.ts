import type { Line } from "./history.ts";

// Re-attaching to a turn that already runs (left the session and came back, other window, schedule, messenger, child session).
// Pure logic with everything outside injected, so it is tested without the Chat component.
export type Phase = "wait" | "stream" | "poll"; // wait: no event yet ("답변을 준비하고 있습니다"); stream: events come; poll: no stream, waiting for the turn to end
export type Deps = {
  attach(onEvent: (e: unknown) => void, signal: AbortSignal): Promise<boolean>; // false: no stream; resolves when the stream ends
  // live=1: waits while the turn's process starts, then asks Pi (after the turn if Pi does not answer in 3 s). wait: an ordinary
  // read, queued behind any turn, so it never returns a turn half done (the final read: another turn may start after the idle check)
  history(signal: AbortSignal, wait?: boolean): Promise<Line[]>;
  running(): Promise<boolean>;
  event(e: unknown): void; // the screen's onEvent (text, tool_start, tool_end, card, and gap); a card event may come twice (see follow)
  show(lines: Line[]): void; // replace the shown lines (an open card stays: confirm-card.ts withOpen)
  finish(lines: Line[]): void; // the turn is over: the server's record
  phase(p: Phase): void;
  sleep(ms: number, signal: AbortSignal): Promise<void>; // resolves early on abort
};
export const POLL_MS = 3000, RETRY_MS = 500;

// Resolves after ms, or at once on abort; leaves no listener on the signal either way.
export const sleep = (ms: number, signal: AbortSignal): Promise<void> => new Promise((res) => {
  if (signal.aborted) return res();
  const done = () => { clearTimeout(t); signal.removeEventListener("abort", done); res(); };
  const t = setTimeout(done, ms);
  signal.addEventListener("abort", done);
});

// Up to and including the last user line: what follows belongs to the running turn and comes from the stream.
export const upToLastUser = (l: Line[]): Line[] => l.slice(0, l.map((x) => x.role).lastIndexOf("user") + 1);

type Hist = { lines: Line[] } | { error: unknown };

// Two history reads per pass. The display read starts at once and is shown uncut, only while no event came: before Pi starts the
// run its history may still end with the previous question, so it is never cut. The seam read starts at the first event (Pi has
// started the run, so the question is in): cut at the last user line, then the events buffered meanwhile and the rest, each once
// (a card event also when it arrives, so its card never waits for that read).
export async function follow(d: Deps, signal: AbortSignal): Promise<void> {
  let reads = 0; // bumped by each seam read and by the final read: a display read shows only if none came after it started
  let now: Phase | undefined;
  const phase = (p: Phase) => { if (p !== now) { now = p; d.phase(p); } };
  const hist = (wait?: boolean): Promise<Hist> => d.history(signal, wait).then((lines): Hist => ({ lines }), (error): Hist => ({ error }));
  // skip: the last pass found no stream, so its display read stands (and the phase stays) unless a stream shows up now.
  const once = async (skip: boolean): Promise<boolean> => {
    const ac = new AbortController(), stop = () => ac.abort();
    signal.addEventListener("abort", stop);
    try {
      const buf: unknown[] = [];
      let seam: Promise<Hist> | undefined, ready = false, any = false, evented!: () => void;
      const first = new Promise<void>((r) => { evented = r; });
      const deliver = (e: unknown) => {
        if ((e as { type?: string })?.type !== "gap" && !any) { any = true; phase("stream"); }
        d.event(e);
      };
      if (!skip) {
        phase("wait");
        const mine = reads;
        void hist().then((r) => { if (mine === reads && !signal.aborted && "lines" in r) d.show(r.lines); });
      }
      const sp = d.attach((e) => {
        // end is never passed on (the close follows; the caller reads the record) and starts no seam read: a turn that failed before
        // Pi recorded its question sends end alone, and a cut at the last user line would hide the previous answer
        if ((e as { type?: string })?.type === "end") return;
        if (ready) return deliver(e);
        buf.push(e);
        // A card goes out at once as well: the seam read can wait behind this very turn (a live read falls back to the queue), and
        // the turn waits for the card's answer. Delivered again after the seam (the screen keeps a card shown by its id).
        if ((e as { type?: string })?.type === "card") deliver(e);
        if (!seam) { reads++; seam = hist(); evented(); }
      }, ac.signal).catch((e) => { if (ac.signal.aborted) return false; throw e; });
      await Promise.race([first, sp]);
      if (signal.aborted) return false;
      if (seam) { // events wait only for this one read (the signal ends it when the screen is left)
        const h = await seam;
        if (signal.aborted) return false;
        if ("error" in h) throw h.error;
        d.show(upToLastUser(h.lines));
        ready = true;
        for (const e of buf.splice(0)) deliver(e);
      }
      const had = await sp;
      if (signal.aborted) return false;
      if (!had) phase("poll"); // nothing to attach to: the display read shows when it answers; wait for the turn to end
      return had;
    } finally { signal.removeEventListener("abort", stop); ac.abort(); }
  };
  try {
    for (let skip = false;;) {
      if (signal.aborted) return; // left during the retry sleep: open no new attach
      const had = await once(skip);
      skip = !had;
      if (signal.aborted) return;
      if (!had) await d.sleep(POLL_MS, signal);
      if (signal.aborted) return;
      if (!(await d.running())) break;
      if (signal.aborted) return;
      if (had) await d.sleep(RETRY_MS, signal); // the next turn already started: attach again
    }
    if (signal.aborted) return;
    reads++; // a display read still out never overwrites the record
    const h = await hist(true); // the turn is over: the server's record (a turn started since is waited out, never shown half done)
    if (signal.aborted) return;
    if ("error" in h) throw h.error;
    d.finish(h.lines);
  } finally { reads++; } // also after a failure: a late display read is dropped
}
