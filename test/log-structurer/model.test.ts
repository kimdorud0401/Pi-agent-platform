import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createServer } from "node:net";
import { ModelFormatError, ModelUnavailableError, createModel } from "../../src/log-structurer/model.ts";
import { fakeModel, type FakeModel } from "./fake-model.ts";

const chunk = { start: 0, end: 10, firstLine: 5, lines: ["a", "b"] };
const arg = (summary = "") => ({ file: "x.log", system: null, summary, chunk });

describe("model", () => {
  let fm: FakeModel;
  const mk = (extra: object = {}) => createModel({ baseUrl: fm.url, model: "m", timeoutMs: 300, maxConcurrent: 2, ...extra });
  beforeEach(async () => void (fm = await fakeModel()));
  afterEach(() => fm.close());

  it("요청 형식", async () => {
    await mk().index(arg());
    const r = fm.requests[0];
    assert.equal(r.body.model, "m");
    assert.equal(r.body.stream, false);
    assert.equal(r.headers.authorization, undefined);
    const user = r.body.messages.at(-1).content as string;
    assert.ok(user.includes("5| a\n6| b"));
    assert.ok(user.includes("[파일] x.log"));
    assert.ok(user.includes("[시스템] (판단 필요)"));
    await mk({ apiKey: "k", baseUrl: fm.url + "/" }).index(arg());
    assert.equal(fm.requests[1].headers.authorization, "Bearer k");
    assert.equal(fm.requests.length, 2);
  });

  it("정상 응답", async () => {
    assert.deepEqual(await mk().index(arg()), [{ time: null, kind: "info", text: "lines 5-6", lines: [5, 6], system: "guess" }]);
    fm.reply(() => ({ raw: '<think>x</think>```json\n{"entries":[]}\n```' }));
    assert.deepEqual(await mk().index(arg()), []);
    fm.reply(() => ({ entries: [{ time: "어제", kind: "step", text: "t", lines: [5, 5] }] }));
    assert.equal((await mk().index(arg()))[0].time, null);
    fm.reply(() => ({ entries: [{ time: "2026-01-02T03:04:05Z", kind: "step", text: "t", lines: [5, 5] }] }));
    assert.equal((await mk().index(arg()))[0].time, "2026-01-02T03:04:05Z");
  });

  it("형식 오류는 한 번 재시도", async () => {
    fm.reply(({ n }) => (n === 1 ? { raw: "not json" } : { entries: [] }));
    assert.deepEqual(await mk().index(arg()), []);
    assert.equal(fm.requests.length, 2);

    const bad: Parameters<FakeModel["reply"]>[0][] = [
      () => ({ raw: "not json" }),
      () => ({ entries: [{ time: null, kind: "info", text: "t", lines: [4, 6] }] }),
      () => ({ entries: [{ time: null, kind: "unprocessed", text: "t", lines: [5, 6] }] }),
      () => ({ entries: [{ time: null, kind: "info", text: "", lines: [5, 6] }] }),
      () => ({ status: 400 }),
    ];
    for (const b of bad) {
      fm.requests.length = 0;
      fm.reply(b);
      await assert.rejects(mk().index(arg()), ModelFormatError);
      assert.equal(fm.requests.length, 2);
    }
  });

  it("응답 없음은 재시도 없이 ModelUnavailableError", async () => {
    const cases: Parameters<FakeModel["reply"]>[0][] = [() => "hang", () => "reset", () => ({ status: 500 }), () => ({ status: 429 }), () => ({ status: 401 })];
    for (const c of cases) {
      fm.requests.length = 0;
      fm.reply(c);
      await assert.rejects(mk().index(arg()), ModelUnavailableError);
      assert.equal(fm.requests.length, 1);
    }
    const port = await new Promise<number>((r) => {
      const s = createServer().listen(0, "127.0.0.1", () => {
        const p = (s.address() as any).port;
        s.close(() => r(p));
      });
    });
    await assert.rejects(mk({ baseUrl: `http://127.0.0.1:${port}/v1` }).index(arg()), ModelUnavailableError);
  });

  it("동시 요청 상한", async () => {
    let seen = 0;
    fm.reply(() => (seen++, "hang")); // 붙잡힌 요청은 abort로 풀어 준다
    const ac = new AbortController();
    const m = createModel({ baseUrl: fm.url, model: "m", timeoutMs: 5000, maxConcurrent: 2 });
    const ps = Array.from({ length: 5 }, () => m.index(arg(), ac.signal).catch((e) => e));
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(seen, 2);
    ac.abort();
    assert.ok((await Promise.all(ps)).every((e) => e instanceof ModelUnavailableError));
  });

  it("signal abort", async () => {
    fm.reply(() => "hang");
    const ac = new AbortController();
    const p = createModel({ baseUrl: fm.url, model: "m", timeoutMs: 5000, maxConcurrent: 2 }).index(arg(), ac.signal);
    setTimeout(() => ac.abort(), 50);
    await assert.rejects(p, ModelUnavailableError);
  });

  it("summarize", async () => {
    assert.equal(await mk().summarize({ previous: "", entries: [{ a: 1 }], maxBytes: 100 }), "요약 1");
    const user = fm.requests[0].body.messages.at(-1).content as string;
    assert.ok(user.includes("[이전 요약]\n(없음)"));
    assert.ok(user.includes('[새 항목]\n{"a":1}'));
    fm.requests.length = 0;
    fm.reply(() => ({ text: "  " }));
    await assert.rejects(mk().summarize({ previous: "p", entries: [], maxBytes: 100 }), ModelFormatError);
    assert.equal(fm.requests.length, 2);
  });
});
