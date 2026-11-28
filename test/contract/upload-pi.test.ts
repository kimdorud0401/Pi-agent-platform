// Real-Pi contract tests for file uploads (needs env PI_CLI): Pi reads its own session's uploads, never another session's;
// an old-layout session (Pi files directly in the session folder) is not disturbed by an uploads/ subfolder.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { SessionManager, UPLOAD_MAX } from "../../src/agent-server/session-manager.ts";
import { paths } from "../../src/shared/paths.ts";
import { startFakeModel } from "../fixtures/fake-model.mjs";

const skip = !process.env.PI_CLI;
const T = { skip, timeout: 60_000 };
const REASON = "path outside allowed roots";
const MARKER = `SECRET-UPLOAD-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const OWN = `own-upload-${Math.random().toString(36).slice(2)}`;

async function env() {
  const model = await startFakeModel();
  const root = mkdtempSync(path.join(tmpdir(), "up-pi-"));
  const p = paths(path.join(root, "nfs"), path.join(root, "logs"));
  mkdirSync(path.join(p.profileDir("p"), "agent"), { recursive: true });
  writeFileSync(path.join(p.profileDir("p"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1", model: "internal/fake", tools: ["read", "grep", "find", "ls"] }));
  writeFileSync(path.join(p.profileDir("p"), "agent", "models.json"), JSON.stringify({ providers: { internal: { baseUrl: model.baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }] } } }));
  const m = new SessionManager({ scriptRoot: "/no-scripts", nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), serverId: "s", addr: "s:1", maxActive: 5, extraPathRoots: [], localRunDir: path.join(root, "local"),
    adapters: { pi: piAdapter }, cliPathFor: () => process.env.PI_CLI ?? "", leaseTtlMs: 5000, renewMs: 500 });
  await m.start();
  // What the model got back from the tool in the last request (tool-role messages only: the marker also sits in the call's arguments).
  const toolOut = () => JSON.stringify((model.lastBody().messages ?? []).filter((x: any) => x.role === "tool").map((x: any) => x.content));
  const call = async (id: string, tool: string, args: object) => { model.queueToolCall(tool, args); await m.send("p", id, "go"); return toolOut(); };
  const uploads = (id: string) => path.join(p.sessionDir("p", id), "uploads");
  return { m, p, model, call, uploads, close: async () => { await m.stop(); await model.close(); rmSync(root, { recursive: true, force: true }); } };
}

for (const lot of [undefined, "L1"]) {
  const who = lot ? "lot 세션" : "lot 없는 세션";
  test(`실제 Pi: ${who}은 자기 uploads를 read로 읽고 다른 세션의 uploads는 read·grep·ls 모두 막힘`, T, async () => {
    const e = await env();
    try {
      const other = await e.m.create({ profile: "p", owner: "u0" });
      await e.m.upload("p", other.id, "secret.txt", Buffer.from(MARKER));
      const s = await e.m.create({ profile: "p", owner: "u1", ...(lot ? { lot } : {}) });
      const { name } = await e.m.upload("p", s.id, "내 로그.txt", Buffer.from(OWN));
      const own = await e.call(s.id, "read", { path: path.join(e.uploads(s.id), name) });
      assert.ok(own.includes(OWN) && !own.includes(REASON), own);
      for (const [tool, args] of [["read", { path: path.join(e.uploads(other.id), "secret.txt") }], ["grep", { path: e.uploads(other.id), pattern: "SECRET" }], ["ls", { path: e.uploads(other.id) }]] as const) {
        const out = await e.call(s.id, tool, args);
        assert.ok(out.includes(REASON) && !out.includes(MARKER), `${tool}: ${out}`);
      }
      // a relative climb from the own uploads folder into the other session
      const rel = await e.call(s.id, "read", { path: path.join(e.uploads(s.id), "..", "..", other.id, "uploads", "secret.txt") });
      assert.ok(rel.includes(REASON) && !rel.includes(MARKER), rel);
    } finally { await e.close(); }
  });
}

test("실제 Pi: 옛 구조 세션(Pi 파일이 세션 폴더에 직접)은 uploads/ 하위 폴더가 있어도 대화가 이어지고 첨부를 읽음", T, async () => {
  const e = await env();
  try {
    const id = "legacy1";
    const dir = e.p.sessionDir("p", id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ id, profile: "p", owner: "u1", createdAt: "2026-01-01T00:00:00.000Z", lastUsedAt: "2026-01-01T00:00:00.000Z" }));
    e.model.queueToolCall("__text__", {});
    await e.m.send("p", id, "first turn");
    // The worst case for a Pi that scanned its session folder recursively: a copy of the real session file, same name, other content.
    const real = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
    assert.equal(real.length, 1, readdirSync(dir).join(","));
    const fake = await e.m.upload("p", id, real[0]!, Buffer.from(readFileSync(path.join(dir, real[0]!), "utf8").replaceAll("first turn", MARKER)));
    assert.equal(fake.name, real[0]);
    const { name } = await e.m.upload("p", id, "note.txt", Buffer.from(OWN));
    // Restart first, so a fresh Pi process starts with uploads/ already present.
    assert.equal(e.m.restartProfile("p").restarted, 1);
    await new Promise((r) => setTimeout(r, 500));
    const out = await e.call(id, "read", { path: path.join(e.uploads(id), name) });
    assert.ok(out.includes(OWN), out);
    const h = JSON.stringify(await e.m.history("p", id));
    assert.ok(h.includes("first turn") && h.includes("go") && !h.includes(MARKER), h);
    assert.ok(JSON.stringify(e.model.lastBody().messages).includes("first turn"), "the restarted Pi sent the old turn to the model");
    assert.ok(!JSON.stringify(e.model.bodies()).includes(MARKER), "the copy in uploads/ never reached the model");
    assert.equal(e.m.restartProfile("p").restarted, 1);
    await new Promise((r) => setTimeout(r, 500));
    e.model.queueToolCall("__text__", {});
    await e.m.send("p", id, "third turn");
    const h2 = JSON.stringify(await e.m.history("p", id));
    assert.ok(h2.includes("first turn") && h2.includes("third turn") && !h2.includes(MARKER), h2);
    assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith(".jsonl")), real, "Pi kept writing the one session file in the session folder");
    const sent = JSON.stringify(e.model.lastBody().messages);
    assert.ok(sent.includes("first turn"), "the model got the old turns after restart");
  } finally { await e.close(); }
});

test("실제 Pi: 5 MiB 파일 read는 잘려서 전달됨(얼마나·어떤 안내인지 기록)", T, async () => {
  const e = await env();
  try {
    const s = await e.m.create({ profile: "p", owner: "u1" });
    const line = "2026-11-19 12:00:00 INFO step=42 value=0.123456789 tool=A\n";
    const body = Buffer.from(line.repeat(Math.floor(UPLOAD_MAX / line.length)));
    const { name } = await e.m.upload("p", s.id, "big.log", body);
    const out = JSON.parse(await e.call(s.id, "read", { path: path.join(e.uploads(s.id), name) })) as unknown[];
    const text = JSON.stringify(out);
    console.log(`[upload-pi] uploaded ${body.length} bytes; tool result reaching the model: ${text.length} chars; tail: ${text.slice(-300)}`);
    assert.ok(text.length < body.length / 10, "Pi truncates a 5 MiB read");
    assert.ok(text.includes("step=42") && text.includes("offset="), "Pi says how to read on");
  } finally { await e.close(); }
});
