// The screen's re-attach logic (reattach.ts follow) against a real SessionManager and fake Pi, in the window real Pi has between
// receiving a prompt and starting its run: the history then still ends with the previous question (fake Pi's __lateuser__).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { SessionManager } from "../../src/agent-server/session-manager.ts";
import { paths } from "../../src/shared/paths.ts";
import { follow, sleep } from "../../desktop/web/src/reattach.ts";
import { toChat, type Line } from "../../desktop/web/src/history.ts";

const brief = (l: Line[]) => l.map((x) => `${x.role}:${x.text}`);

test("가짜 Pi: 프로세스가 뜨기 전에 붙어도 이전 대화가 앞 답까지 보이고, 이번 질문이 늦게 기록에 들어가도 새 답은 이번 질문 아래에 이어진다", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "reattach-pi-"));
  const p = paths(path.join(root, "nfs"), path.join(root, "logs"));
  mkdirSync(path.join(p.profileDir("p1"), "agent"), { recursive: true });
  writeFileSync(path.join(p.profileDir("p1"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake", idleTimeoutSec: 600 }));
  const m = new SessionManager({
    nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), serverId: "t1", addr: "t1:1", maxActive: 5,
    extraPathRoots: [], localRunDir: path.join(root, "local"), adapters: { pi: piAdapter },
    cliPathFor: () => path.resolve(import.meta.dirname, "../fixtures/fake-pi.mjs"), leaseTtlMs: 3000, renewMs: 300,
  });
  const ac = new AbortController();
  try {
    await m.start();
    const { id } = await m.create({ profile: "p1", owner: "u" });
    await m.send("p1", id, "q1");
    m.restartProfile("p1"); // the next turn starts its process again: the screen attaches before it is up
    const run = m.send("p1", id, "__lateuser__");
    run.catch(() => {});
    const shown: Line[][] = [], events: unknown[] = [], atFirstEvent: Line[][] = [];
    let finished: Line[] | undefined;
    const done = follow({
      attach: (on, signal) => new Promise<boolean>((res) => {
        const off = m.attach("p1", id, (e) => { on(e); if (e.type === "end") res(true); });
        if (!off) return res(false);
        signal.addEventListener("abort", () => { off(); res(false); });
      }),
      history: async (_s, wait) => toChat(await m.history("p1", id, false, !wait)),
      running: async () => m.running("p1", id),
      event: (e) => { if (!events.length) atFirstEvent.push(shown.at(-1) ?? []); events.push(e); },
      show: (l) => { shown.push(l); },
      finish: (l) => { finished = l; },
      phase: () => {},
      sleep,
    }, ac.signal);
    for (const end = Date.now() + 10_000; !events.length; await sleep(10, ac.signal)) if (Date.now() > end) throw new Error("no event");
    for (const l of shown) assert.ok(brief(l).includes("assistant:echo: q1"), JSON.stringify(brief(l))); // the previous answer is never hidden (the display read may also come too late to show)
    assert.deepEqual(brief(atFirstEvent[0]!), ["user:q1", "assistant:echo: q1", "user:__lateuser__"]); // the seam: cut after this turn's question
    assert.deepEqual(events, [{ type: "text", delta: "late" }]);
    await m.abort("p1", id);
    await run.catch(() => {});
    await done;
    assert.deepEqual(brief(finished!).slice(0, 3), ["user:q1", "assistant:echo: q1", "user:__lateuser__"]);
  } finally {
    ac.abort();
    await m.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("가짜 Pi: 쉬는 것을 본 바로 뒤 다른 턴이 시작해도 마지막 기록은 그 턴이 끝난 뒤에 읽혀 반쯤 된 기록으로 끝나지 않는다", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "reattach-pi-"));
  const p = paths(path.join(root, "nfs"), path.join(root, "logs"));
  mkdirSync(path.join(p.profileDir("p1"), "agent"), { recursive: true });
  writeFileSync(path.join(p.profileDir("p1"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake", idleTimeoutSec: 600 }));
  const m = new SessionManager({
    nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), serverId: "t1", addr: "t1:1", maxActive: 5,
    extraPathRoots: [], localRunDir: path.join(root, "local"), adapters: { pi: piAdapter },
    cliPathFor: () => path.resolve(import.meta.dirname, "../fixtures/fake-pi.mjs"), leaseTtlMs: 3000, renewMs: 300,
  });
  const ac = new AbortController();
  try {
    await m.start();
    const { id } = await m.create({ profile: "p1", owner: "u" });
    await m.send("p1", id, "q1");
    let next: Promise<unknown> | undefined, finished: Line[] | undefined;
    const done = follow({
      attach: async () => false,
      history: async (_s, wait) => toChat(await m.history("p1", id, false, !wait)),
      running: async () => { // idle now; another turn starts right after this answer, before the final read
        const idle = !m.running("p1", id);
        let started!: () => void;
        const streaming = new Promise<void>((r) => (started = r));
        next = m.send("p1", id, "__partial__", { onEvent: () => started() });
        next.catch(() => {});
        await streaming;
        return !idle;
      },
      event: () => {}, show: () => {},
      finish: (l) => { finished = l; },
      phase: () => {},
      sleep: (_ms, s) => sleep(10, s),
    }, ac.signal);
    await sleep(500, ac.signal);
    assert.equal(finished, undefined); // still behind the running turn, not its half-done record
    await m.abort("p1", id);
    await next!.catch(() => {});
    await done;
    assert.ok(brief(finished!).includes("user:__partial__"), JSON.stringify(brief(finished!)));
  } finally {
    ac.abort();
    await m.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
