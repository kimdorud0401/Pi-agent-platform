import { useEffect, useRef, useState } from "react";
import { api, errText } from "./api.ts";
import { elapsedText, freshChildren, keepReading, nowText, reasonText, runningChild, stateClass, stateText, stopLocked, summaryText } from "./tasks.ts";
import type { Task } from "./tasks.ts";

const POLL_MS = 2000;

// The tasks an orchestrator session handed out. Read once on open, then every 2 s while `active` (the parent runs a turn) or the last
// list read has a task queued or running (children end after the parent turn when it was stopped), also after a failed read; a 404
// (the parent was deleted) or leaving the screen stops it. Nothing shows while there are no tasks.
// 멈춤 reads the list first and stops the child only while that task still runs (shortcut: a task that ends between that read and
// the abort leaves a gap in which a person's next turn on the child could be stopped; closing it needs a per-turn abort on the server).
export function Tasks({ profile, id, active, onOpen, onChild, onError }: { profile: string; id: string; active: boolean; onOpen: (child: string) => void; onChild: () => void; onError: (m: string) => void }) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [stopAt, setStopAt] = useState<Record<string, number>>({}); // child -> when its stop was asked: the button stays off for a while
  const [gen, setGen] = useState(0); // bump to read now
  const [now, setNow] = useState(Date.now());
  const known = useRef(new Set<string>());
  const onChildNow = useRef(onChild); onChildNow.current = onChild;
  const last = useRef<{ key: string; tasks: Task[] }>({ key: "", tasks: [] }); // the list last read, kept across effect runs
  const key = `${profile}/${id}`;
  // live: false once this screen moved on (another session, unmounted): a late answer then changes nothing.
  const read = async (live: () => boolean = () => true): Promise<Task[]> => {
    const r = await api<{ tasks?: Task[] }>(`/v1/sessions/${profile}/${id}/tasks`);
    const l = Array.isArray(r.tasks) ? r.tasks : [];
    if (!live()) return l;
    last.current = { key, tasks: l };
    setTasks(l);
    const fresh = freshChildren(known.current, l);
    fresh.forEach((s) => known.current.add(s));
    if (fresh.length) onChildNow.current();
    return l;
  };
  useEffect(() => {
    let live = true, t: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      let err: unknown;
      try { await read(() => live); } catch (e) { err = e; }
      if (live && keepReading(active, last.current.key === key ? last.current.tasks : [], err)) t = setTimeout(() => void tick(), POLL_MS);
    };
    void tick();
    return () => { live = false; clearTimeout(t); };
  }, [profile, id, active, gen]);
  const running = tasks.some((x) => x.state === "running");
  useEffect(() => { if (!running) return; setNow(Date.now()); const i = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(i); }, [running]);
  const halt = async (task: string, child: string) => {
    setStopAt((s) => ({ ...s, [child]: Date.now() }));
    try {
      if (runningChild(await read(), task) === child) await api(`/v1/sessions/${profile}/${child}/abort`, { method: "POST" });
      setGen((n) => n + 1);
    } catch (e) { setStopAt(({ [child]: _gone, ...s }) => s); onError(errText(e)); }
  };
  if (!tasks.length) return null;
  return (
    <section className="tasks" aria-label="맡긴 일">
      <details open={tasks.length <= 6}>
        <summary>{summaryText(tasks)}</summary>
        <ul className="task-list">
          {tasks.map((x) => {
            const sec = elapsedText(x, now), what = x.state === "running" ? nowText(x.now) : "", why = x.state === "failed" || x.state === "stopped" || x.state === "timeout" ? reasonText(x.reason) : "";
            return (
              <li key={x.id} className="task">
                <span className="task-title" title={x.title}>{x.title}</span>
                <span className={stateClass(x.state)}>{stateText(x.state)}</span>
                {sec && <span className="task-time">{sec}</span>}
                {x.session && <button type="button" className="sm" aria-label={`${x.title} 열기`} onClick={() => onOpen(x.session!)}>열기</button>}
                {x.state === "running" && x.session && (() => { const off = stopLocked(stopAt[x.session], now); return <button type="button" className="sm danger" aria-label={`${x.title} 멈춤`} disabled={off} onClick={() => void halt(x.id, x.session!)}>{off ? "멈추는 중" : "멈춤"}</button>; })()}
                {(what || why) && <span className="task-note" title={what || why}>{what || why}</span>}
              </li>
            );
          })}
        </ul>
      </details>
    </section>
  );
}
