// An install where no profile has subscriptionRefs behaves as before the feature: same bytes to the agent server, no relay port,
// the same run copy (a hand-made providers.anthropic included), no new file under auth/.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { createRelay } from "../../src/agent-server/subscription-relay.ts";
import { addProfile, announce, mkEnv, mkSession, TOKEN } from "./env.ts";

const files = (d: string) => existsSync(d) ? readdirSync(d, { recursive: true }).map(String).sort() : [];
// Every file under d with its bytes (folders as names only).
const tree = (d: string) => Object.fromEntries(files(d).map((f) => { const p = path.join(d, f); return [f, statSync(p).isFile() ? readFileSync(p).toString("base64") : "<dir>"]; }));

// Captured from the gateway at 0015091 (before subscription login) with the same calls; <addr> is the agent server, S1 the session.
const BEFORE = (addr: string) => [
  `POST /internal/sessions/p1 HTTP/1.1\r\nx-internal-token: ${TOKEN}\r\nx-caller-subject: root\r\ncontent-type: application/json\r\ncontent-length: 2\r\nHost: ${addr}\r\nConnection: keep-alive\r\n\r\n{}`,
  `POST /internal/sessions/p1/S1/messages HTTP/1.1\r\nx-internal-token: ${TOKEN}\r\nx-caller-subject: root\r\ncontent-type: application/json\r\ncontent-length: 16\r\nHost: ${addr}\r\nConnection: keep-alive\r\n\r\n{"message":"hi"}`,
  `POST /internal/sessions/p1/S1/messages HTTP/1.1\r\nx-internal-token: ${TOKEN}\r\nx-caller-subject: root\r\ncontent-type: application/json\r\ncontent-length: 16\r\nHost: ${addr}\r\nConnection: keep-alive\r\n\r\n{"message":"hi"}`,
  `GET /internal/sessions/p1/S1/messages HTTP/1.1\r\nx-internal-token: ${TOKEN}\r\nx-caller-subject: root\r\nHost: ${addr}\r\nConnection: keep-alive\r\n\r\n`,
  `PUT /internal/sessions/p1/S1/model HTTP/1.1\r\nx-internal-token: ${TOKEN}\r\nx-caller-subject: root\r\ncontent-type: application/json\r\ncontent-length: 25\r\nHost: ${addr}\r\nConnection: keep-alive\r\n\r\n{"model":"internal/fake"}`,
  `POST /internal/sessions/p1/S1/abort HTTP/1.1\r\nx-internal-token: ${TOKEN}\r\nx-caller-subject: root\r\nHost: ${addr}\r\nConnection: keep-alive\r\nContent-Length: 0\r\n\r\n`,
];

test("the gateway's requests to the agent server are byte for byte those of the gateway before the feature", async () => {
  const e = await mkEnv();
  writeFileSync(path.join(e.p.profileDir("p1"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake" }));
  const reqs: string[] = [];
  const sock = net.createServer((s) => {
    let raw = "";
    s.on("data", (b) => {
      raw += b.toString("latin1");
      const h = raw.indexOf("\r\n\r\n");
      if (h < 0 || raw.length < h + 4 + Number(/content-length: (\d+)/i.exec(raw)?.[1] ?? 0)) return;
      reqs.push(raw);
      const line = raw.split("\r\n")[0]!;
      raw = "";
      let body = "{}", type = "application/json";
      if (/^POST \/internal\/sessions\/p1 /.test(line)) {
        mkdirSync(e.p.sessionDir("p1", "S1"), { recursive: true });
        writeFileSync(path.join(e.p.sessionDir("p1", "S1"), "meta.json"), JSON.stringify({ id: "S1", profile: "p1", owner: "root" }));
        body = JSON.stringify({ id: "S1", owner: "root" });
      } else if (line.startsWith("POST") && line.includes("/messages")) { type = "text/event-stream"; body = `data: ${JSON.stringify({ type: "done", text: "ok" })}\n\n`; }
      else if (line.startsWith("GET")) body = "[]";
      s.write(`HTTP/1.1 200 OK\r\ncontent-type: ${type}\r\ncontent-length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    });
  });
  await new Promise<void>((r) => sock.listen(0, "127.0.0.1", r));
  const addr = `127.0.0.1:${(sock.address() as net.AddressInfo).port}`;
  announce(e, addr);
  try {
    assert.equal((await e.call("POST", "/v1/sessions", e.k.admin, { profile: "p1" })).status, 200);
    assert.equal((await e.call("POST", "/v1/sessions/p1/S1/messages", e.k.admin, { message: "hi" })).status, 200);
    assert.equal((await e.call("POST", "/v1/sessions/p1/S1/messages", e.k.admin, { message: "hi" }, { accept: "text/event-stream" })).status, 200);
    assert.equal((await e.call("GET", "/v1/sessions/p1/S1/messages", e.k.admin)).status, 200);
    assert.equal((await e.call("PUT", "/v1/sessions/p1/S1/model", e.k.admin, { model: "internal/fake" })).status, 200);
    assert.equal((await e.call("POST", "/v1/sessions/p1/S1/abort", e.k.admin)).status, 200);
    assert.deepEqual(reqs, BEFORE(addr));
  } finally { sock.close(); }
});

test("no subscriptionRefs anywhere: no relay port, no auth file, the run copy as before even with a hand-made providers.anthropic", async () => {
  const relay = createRelay();
  const accepted: string[] = [];
  const accept = relay.accept;
  relay.accept = (v) => { accepted.push(v); accept(v); };
  const e = await mkEnv({ maxActive: [5], relay: () => relay });
  // A profile written by hand before the feature: an anthropic/ ref in modelRefs and its own provider entry with a key.
  addProfile(e, "hm", { runtimeVersion: "1.5.2", model: "anthropic/x", modelRefs: ["anthropic/x"] });
  const hmAgent = path.join(e.p.profileDir("hm"), "agent");
  writeFileSync(path.join(hmAgent, "models.json"), JSON.stringify({ providers: { anthropic: { baseUrl: "http://127.0.0.1:9/v1", api: "anthropic-messages", apiKey: "k", models: [{ id: "x" }] } } }, null, 2));
  const admin = (await e.keys.issue({ subject: "root2", profiles: ["p1", "hm"], admin: true })).key;
  const authBefore = tree(e.p.authDir);
  const profileBytes = () => ["profile.json", "agent/models.json"].map((f) => readFileSync(path.join(e.p.profileDir("hm"), f), "utf8"));
  const hmBefore = profileBytes();

  for (const profile of ["p1", "hm"]) {
    const id = await mkSession(e, profile);
    const sid = profile === "p1" ? id : (await e.call("POST", "/v1/sessions", admin, { profile })).json.id;
    const key = profile === "p1" ? e.k.admin : admin;
    assert.equal((await e.call("POST", `/v1/sessions/${profile}/${sid}/messages`, key, { message: "hi" })).status, 200);
    assert.equal((await e.call("GET", `/v1/sessions/${profile}/${sid}/messages`, key)).status, 200);
    // The run copy holds every file of the profile's agent folder byte for byte, plus what session start always adds; no auth.json.
    const runAgent = readdirSync(e.root).filter((d) => d.startsWith("local")).flatMap((d) => files(path.join(e.root, d)).filter((f) => f.endsWith(`${sid}${path.sep}agent`)).map((f) => path.join(e.root, d, f)))[0]!;
    assert.ok(runAgent, "the run copy exists while the session lives");
    const run = tree(runAgent), prof = tree(path.join(e.p.profileDir(profile), "agent"));
    const { "APPEND_SYSTEM.md": _added, ...same } = run;
    assert.deepEqual(same, prof);
    assert.equal("auth.json" in run, false);
  }
  assert.equal(relay.address(), null, "no relay port was opened");
  assert.deepEqual(accepted, [], "no hand-off reached the agent server");

  // Opening the admin page's subscription section creates and changes nothing under auth/.
  assert.equal((await e.call("GET", "/v1/admin/subscriptions", admin)).status, 200);
  assert.deepEqual(tree(e.p.authDir), authBefore);
  assert.equal(files(e.p.authDir).includes("subscriptions.json"), false);
  assert.deepEqual(profileBytes(), hmBefore);
});

// With a catalogue that lists the model, so the save reaches the hand-made check itself (not a 400 for an unknown model).
test("F1, F2: hand-made anthropic entries survive model saves when the catalogue lists the model", async () => {
  const e = await mkEnv({ gw: { _subscription: { catalog: async (v: unknown, id: string) => (v === "1.5.2" && id === "anthropic" ? [{ id: "x", name: "X", reasoning: false, contextWindow: 200000 }] : null) } } });
  const bytes = (p: string) => ["profile.json", "agent/models.json"].map((f) => readFileSync(path.join(e.p.profileDir(p), f), "utf8"));
  const save = (p: string, refs: string[], def: string) => e.call("PUT", `/v1/admin/profiles/${p}/models`, e.k.admin, { refs, default: def });
  // F1: no subscriptionRefs, and an entry shaped exactly like ours: still the operator's.
  addProfile(e, "f1", { runtimeVersion: "1.5.2", model: "internal/fake" });
  writeFileSync(path.join(e.p.profileDir("f1"), "agent", "models.json"), JSON.stringify({ providers: { internal: { baseUrl: "http://h/v1", api: "openai-completions", apiKey: "K", models: [{ id: "fake" }] }, anthropic: { models: [{ id: "A" }] } } }));
  const f1 = bytes("f1");
  const r1 = await save("f1", ["anthropic/x"], "anthropic/x");
  assert.deepEqual([r1.status, r1.json.error], [409, "이 프로파일에는 손으로 만든 anthropic 설정이 있습니다."]);
  assert.deepEqual(bytes("f1"), f1);
  // F2: hand-written modelRefs and a keyed entry. Naming it is 409; leaving it out takes the ref out of modelRefs and keeps the entry.
  addProfile(e, "f2", { runtimeVersion: "1.5.2", model: "anthropic/x", modelRefs: ["anthropic/x"] });
  const entry = { baseUrl: "http://127.0.0.1:9/v1", api: "anthropic-messages", apiKey: "sk-ant-api-HAND", models: [{ id: "x" }] };
  writeFileSync(path.join(e.p.profileDir("f2"), "agent", "models.json"), JSON.stringify({ providers: { anthropic: entry } }));
  const f2 = bytes("f2");
  const r2 = await save("f2", ["anthropic/x"], "anthropic/x");
  assert.deepEqual([r2.status, r2.json.error], [409, "이 프로파일에는 손으로 만든 anthropic 설정이 있습니다."]);
  assert.deepEqual(bytes("f2"), f2);
  const r3 = await save("f2", [], "anthropic/x");
  assert.equal(r3.status, 200, r3.text);
  const pj = JSON.parse(bytes("f2")[0]!);
  assert.deepEqual([pj.modelRefs, pj.subscriptionRefs, pj.model], [["anthropic/x"], undefined, "anthropic/x"]);
  assert.equal(JSON.stringify(JSON.parse(bytes("f2")[1]!).providers.anthropic), JSON.stringify(entry));
  // L2, L3: the save the screens send with nothing changed leaves both files byte for byte, in any formatting; a ticked catalogue model beside it is the Korean 409.
  const odd = ['{ "model":"anthropic/x", "modelRefs":["anthropic/x"], "agent":"pi", "runtimeVersion":"1.5.2" }', '{ "providers": {"anthropic": {"baseUrl":"http://127.0.0.1:9/v1","api":"anthropic-messages","apiKey":"sk-ant-api-HAND","models":[{"id":"x"}]}} }'];
  writeFileSync(path.join(e.p.profileDir("f2"), "profile.json"), odd[0]!);
  writeFileSync(path.join(e.p.profileDir("f2"), "agent", "models.json"), odd[1]!);
  const r4 = await save("f2", [], "anthropic/x");
  assert.equal(r4.status, 200, r4.text);
  assert.deepEqual(bytes("f2"), odd);
  const r5 = await save("f2", ["anthropic/x"], "anthropic/x");
  assert.deepEqual([r5.status, r5.json.error], [409, "이 프로파일에는 손으로 만든 anthropic 설정이 있습니다."]);
  assert.deepEqual(bytes("f2"), odd);
});
