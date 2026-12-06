import { useEffect, useRef, useState } from "react";
import { api, errText } from "./api.ts";
import { elapsedText, freshChildren, nowText, pending, reasonText, stateClass, stateText, summaryText } from "./tasks.ts";
import type { Task } from "./tasks.ts";

const POLL_MS = 2000;

// The tasks an orchestrator session handed out. Read once on open, then every 2 s while `active` (the parent runs a turn) or a task is
// queued or running (children end after the parent turn when it was stopped); leaving the screen stops it. A failed read is ignored and
// tried again at the next tick. Nothing shows while there are no tasks.
export function Tasks({ profile, id, active, onOpen, onChild, onError }: { profile: string; id: string; active: boolean; onOpen: (child: string) => void; onChild: () => void; onError: (m: string) => void }) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [stop, setStop] = useState<string[]>([]); // children whose stop was asked: the button stays off, so a double click sends one
  const [gen, setGen] = useState(0); // bump to read now
  const [now, setNow] = useState(Date.now());
  const known = useRef(new Set<string>());
  const onChildNow = useRef(onChild); onChildNow.current = onChild;
  useEffect(() => {
    let live = true, t: ReturnType<typeof setTimeout> | undefined, open = false;
    const tick = async () => {
      try {
        const r = await api<{ tasks?: Task[] }>(`/v1/sessions/${profile}/${id}/tasks`);
        if (!live) return;
        const l = Array.isArray(r.tasks) ? r.tasks : [];
        setTasks(l);
        const fresh = freshChildren(known.current, l);
        fresh.forEach((s) => known.current.add(s));
        if (fresh.length) onChildNow.current();
        open = pending(l);
      } catch { /* the next tick tries again */ }
      if (live && (active || open)) t = setTimeout(() => void tick(), POLL_MS);
    };
    void tick();
    return () => { live = false; clearTimeout(t); };
  }, [profile, id, active, gen]);
  const running = tasks.some((x) => x.state === "running");
  useEffect(() => { if (!running) return; setNow(Date.now()); const i = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(i); }, [running]);
  const halt = async (child: string) => {
    setStop((s) => [...s, child]);
    try { await api(`/v1/sessions/${profile}/${child}/abort`, { method: "POST" }); setGen((n) => n + 1); }
    catch (e) { setStop((s) => s.filter((x) => x !== child)); onError(errText(e)); }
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
                {x.state === "running" && x.session && <button type="button" className="sm danger" aria-label={`${x.title} 멈춤`} disabled={stop.includes(x.session)} onClick={() => void halt(x.session!)}>{stop.includes(x.session) ? "멈추는 중" : "멈춤"}</button>}
                {(what || why) && <span className="task-note" title={what || why}>{what || why}</span>}
              </li>
            );
          })}
        </ul>
      </details>
    </section>
  );
}
