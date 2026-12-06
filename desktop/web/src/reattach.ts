import type { Line } from "./history.ts";

// Re-attaching to a turn that already runs (left the session and came back, other window, schedule, messenger, child session).
// Pure logic with everything outside injected, so it is tested without the Chat component.
export type Phase = "wait" | "stream" | "poll"; // wait: no event yet ("답변을 준비하고 있습니다"); stream: events come; poll: no stream, waiting for the turn to end
export type Deps = {
  attach(onEvent: (e: unknown) => void, signal: AbortSignal): Promise<boolean>; // false: no stream; resolves when the stream ends
  history(): Promise<Line[]>; // live=1; may wait while the process starts
  running(): Promise<boolean>;
  event(e: unknown): void; // the screen's onEvent (text, tool_start, tool_end, and gap)
  show(lines: Line[]): void; // replace the shown lines
  finish(lines: Line[]): void; // the turn is over: the server's record
  phase(p: Phase): void;
  sleep(ms: number, signal: AbortSignal): Promise<void>; // resolves early on abort
};
export const POLL_MS = 3000, RETRY_MS = 500;

// Up to and including the last user line: what follows belongs to the running turn and comes from the stream.
export const upToLastUser = (l: Line[]): Line[] => l.slice(0, l.map((x) => x.role).lastIndexOf("user") + 1);

type Hist = { lines: Line[] } | { error: unknown };

export async function follow(d: Deps, signal: AbortSignal): Promise<void> {
  let current = true; // a late history answer may still be shown
  const hist = (): Promise<Hist> => d.history().then((lines): Hist => ({ lines }), (error): Hist => ({ error }));
  // skip: the last pass found no stream, so do not ask for the history again (it may wait for the whole turn) unless a stream shows up now.
  const once = async (skip: boolean): Promise<boolean> => {
    const ac = new AbortController(), stop = () => ac.abort();
    signal.addEventListener("abort", stop);
    try {
      const buf: unknown[] = [];
      let ready = false, any = false;
      const deliver = (e: unknown) => {
        const t = (e as { type?: string })?.type;
        if (t === "end") return; // the close follows; the caller reads the record
        if (t !== "gap" && !any) { any = true; d.phase("stream"); }
        d.event(e);
      };
      d.phase("wait");
      let hr: Promise<Hist> | undefined, open!: (v: "history" | "none") => void;
      const gate = new Promise<"history" | "none">((r) => { open = r; });
      const start = () => { if (!hr) { hr = hist(); void hr.then(() => open("history")); } };
      if (!skip) start();
      const sp = d.attach((e) => { start(); if (ready) deliver(e); else buf.push(e); }, ac.signal)
        .catch((e) => { if (ac.signal.aborted) return false; throw e; })
        .then((v) => { if (v) start(); else open("none"); return v; });
      const first = await gate;
      if (signal.aborted) return false;
      if (first === "none") { // nothing to attach to: show the history when it answers, and wait for the turn to end
        d.phase("poll");
        void hr?.then((r) => { if (current && !signal.aborted && "lines" in r) d.show(r.lines); });
        return false;
      }
      const h = await hr!;
      if ("error" in h) throw h.error;
      d.show(upToLastUser(h.lines));
      ready = true;
      for (const e of buf.splice(0)) deliver(e);
      const had = await sp;
      if (signal.aborted) return false;
      if (!had) { d.show(h.lines); d.phase("poll"); return false; } // the 204 came after the history
      return true;
    } finally { signal.removeEventListener("abort", stop); ac.abort(); }
  };
  try {
    for (let skip = false;;) {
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
    current = false;
    const h = await hist(); // the turn is over: the server's record
    if (signal.aborted) return;
    if ("error" in h) throw h.error;
    d.finish(h.lines);
  } finally { current = false; }
}
