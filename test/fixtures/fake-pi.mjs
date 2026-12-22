// Fake `pi --mode rpc`: just enough of the protocol for adapter tests.
// Magic prompts: __crash__ exits 1, __hang__ never settles (abort settles it unless the id has "ignoreabort"),
// __reject__ makes prompt fail, __handled__ returns disposition handled, __late__ emits a stray late response,
// __modelerror__ ends with stopReason "error" and no text, __model__ answers "model: <provider>/<id>" (the current model),
// __tool__ / __toolfail__ add a read call that succeeds / fails with "ENOENT: no such file", __partial__ streams "part" and a
// failed bash call ("boom"), then hangs like __hang__. __lateuser__: like real Pi, the question joins the history only when the run
// starts (400 ms after the prompt arrives here; real Pi answers the prompt only at the end of that window; get_messages meanwhile
// still ends with the previous question), then streams "late" and hangs like __hang__.
// __ui__<json> emits an extension_ui_request; extension_ui_response lines from the adapter are appended to ui-responses.jsonl.
// __uiabort__<json> hangs like __hang__ and emits that request (id "u1") when abort arrives, before the run ends: a tool call
// Pi had already sent that the adapter reads only after its abort began.
// Lot wiki prompts have their own markers (see the "[새 로그 범위]" branch below).
// Behavior flags ride in --session-id (the adapter passes no other env): "failstate" makes get_state fail,
// "ignoreabort" makes abort a no-op, "nostats" makes get_session_stats fail, "statsfailfirst" fails only its first call,
// "slowstats" never answers it.
// get_session_stats: cumulative totals (input +100 of which cacheRead +20, output +10, cost +0.001 per answered prompt, contextUsage 12.34 %), counted from
// the assistant messages in the session file, so a respawn or fork starts with the inherited totals as real Pi does.
import fs from "node:fs";
import path from "node:path";

const argv = process.argv.slice(2);
const arg = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
const sessionDir = arg("--session-dir");
let sessionId = arg("--session-id") ?? "fake-id";
const forkFile = arg("--fork");
const failState = sessionId.includes("failstate"), ignoreAbort = sessionId.includes("ignoreabort");
if (sessionId.includes("failstart")) { process.stderr.write("fatal: bad agent dir\n"); process.exit(1); }
// Profile env FAKE_PI_STDERR=<NAME>: "<NAME>=<its value>" goes to stderr at start (a Pi that echoes its environment); with
// FAKE_PI_FAIL=exit it then exits 1, with FAKE_PI_FAIL=state get_state fails with that line as its error.
const echoed = process.env.FAKE_PI_STDERR ? `${process.env.FAKE_PI_STDERR}=${process.env[process.env.FAKE_PI_STDERR] ?? ""}` : "";
if (echoed) process.stderr.write(`${echoed}\n`);
if (echoed && process.env.FAKE_PI_FAIL === "exit") process.exit(1);
const messages = [];
let file;
let hanging = false;
let uiOnAbort; // __uiabort__
let lastText;
let slowText = false;
let statsAsked = 0;
let spent = 0; // model calls that left no assistant message (__modelerror__)
// set_model state; get_state reports it and the magic prompt __model__ answers with it.
const model = (() => { const m = arg("--model") ?? ""; const i = m.indexOf("/"); return { provider: m.slice(0, i), id: m.slice(i + 1) }; })();

const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const readLines = (f) => fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

if (sessionDir && !failState) {
  fs.mkdirSync(sessionDir, { recursive: true });
  const existing = fs.readdirSync(sessionDir).find((f) => f.endsWith(`_${sessionId}.jsonl`));
  if (existing) {
    file = path.join(sessionDir, existing);
    messages.push(...readLines(file));
  } else if (forkFile) {
    file = path.join(sessionDir, `${Date.now()}_${sessionId}.jsonl`);
    fs.copyFileSync(forkFile, file);
    messages.push(...readLines(file));
  }
}
const append = (m) => {
  messages.push(m);
  if (!sessionDir) return;
  file ??= path.join(sessionDir, `${Date.now()}_${sessionId}.jsonl`);
  fs.appendFileSync(file, JSON.stringify(m) + "\n");
};
const settle = () => {
  out({ type: "agent_end", messages: [] }); // arrives BEFORE agent_settled
  setTimeout(() => out({ type: "agent_settled" }), 20);
};

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (line.trim()) handle(JSON.parse(line));
  }
});
process.stdin.on("end", () => process.exit(0));

function handle(c) {
  const ok = (command, data) => out({ id: c.id, type: "response", command, success: true, ...(data === undefined ? {} : { data }) });
  switch (c.type) {
    case "get_state":
      if (echoed && process.env.FAKE_PI_FAIL === "state") return out({ id: c.id, type: "response", command: "get_state", success: false, error: `bad environment ${echoed}` });
      if (failState) return out({ id: c.id, type: "response", command: "get_state", success: false, error: "bad model" });
      return ok("get_state", { sessionId, sessionFile: file, messageCount: messages.length, model: { ...model } });
    case "set_model":
      if (c.modelId === "__bad__") return out({ id: c.id, type: "response", command: "set_model", success: false, error: `Model not found: ${c.provider}/${c.modelId}` });
      model.provider = c.provider; model.id = c.modelId;
      return ok("set_model", { id: c.modelId, provider: c.provider });
    case "get_session_stats": {
      if (sessionId.includes("slowstats")) return;
      if (sessionId.includes("nostats") || (sessionId.includes("statsfailfirst") && !statsAsked++)) return out({ id: c.id, type: "response", command: c.type, success: false, error: "stats unavailable" });
      const n = messages.filter((m) => m.role === "assistant").length + spent;
      return ok("get_session_stats", { tokens: { input: 80 * n, output: 10 * n, cacheRead: 20 * n, cacheWrite: 0, total: 110 * n }, cost: Math.round(n * 1000) / 1e6, contextUsage: { tokens: 1234, contextWindow: 10000, percent: 12.34 } });
    }
    case "get_available_models":
      return ok("get_available_models", { models: [] });
    case "get_messages":
      return ok("get_messages", { messages });
    case "new_session": // like Pi 1.5.2: empty conversation, new session file, session totals start from zero
      messages.length = 0;
      file = undefined;
      spent = 0;
      return ok("new_session", { cancelled: false });
    case "get_last_assistant_text":
      {
      const reply = () => ok("get_last_assistant_text", lastText ? { text: lastText } : {});
      return slowText ? void setTimeout(reply, 1500) : reply();
    }
    case "extension_ui_response": // written by the adapter; the tests read them back from ui-responses.jsonl in the cwd
      return fs.appendFileSync("ui-responses.jsonl", JSON.stringify(c) + "\n");
    case "abort":
      if (uiOnAbort) out(uiOnAbort);
      uiOnAbort = undefined;
      ok("abort");
      if (hanging && !ignoreAbort) {
        hanging = false;
        out({ type: "message_end", message: { role: "assistant", stopReason: "aborted" } }); // as real Pi ends an aborted run
        settle();
      }
      return;
    case "prompt": {
      const m = c.message;
      if (m === "__crash__") process.exit(1);
      if (m === "__reject__") return out({ id: c.id, type: "response", command: "prompt", success: false, error: "prompt rejected" });
      if (m === "__handled__") return ok("prompt", { disposition: "handled" });
      ok("prompt");
      if (m === "__lateuser__") return void setTimeout(() => { append({ role: "user", content: m }); out({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "late" } }); hanging = true; }, 400);
      append({ role: "user", content: m });
      if (m === "__hang__") return void (hanging = true);
      if (m.startsWith("__uiabort__")) { uiOnAbort = { type: "extension_ui_request", id: "u1", ...JSON.parse(m.slice(11)) }; return void (hanging = true); }
      if (m === "__partial__") {
        out({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "part" } });
        out({ type: "tool_execution_start", toolCallId: "p1", toolName: "bash", args: { command: "ls" } });
        out({ type: "tool_execution_end", toolCallId: "p1", toolName: "bash", result: { content: [{ type: "text", text: "boom" }] }, isError: true });
        return void (hanging = true);
      }
      // Lot wiki prompts (they carry "[새 로그 범위]"): markers inside the range files pick the behaviour. A normal turn emits a read
      // tool_start per range file (not with __wikinoread__) and appends each header line up to " →" to overview.md in the cwd (the wiki
      // folder); __wikiargs__ also dumps argv, the guard env, the prompt and the range files to args.md, __wikireport__ ends with
      // "자세히:"/"훑음:" lines. history.txt gets "<conversation length> <pid>" per wiki prompt (1 = fresh conversation; same pid = same process).
      // Markers: __wikihang__ hangs silently, __wikihangout__ streams some text then hangs, __wikifail__ errors without a message,
      // __wiki503__ errors with "503: ...", __wikiempty__ stops with no text, __wikilength__ stops with stopReason "length".
      if (m.includes("[새 로그 범위]")) {
        fs.appendFileSync("history.txt", `${messages.length} ${process.pid}\n`);
        // Header lines "- <file> <a>-<b>줄 (원본 인코딩 <enc>) → <range file>"; the markers ride in the range files.
        const all = m.split("\n");
        const from = all.indexOf("[새 로그 범위]") + 1;
        const heads = all.slice(from, all.indexOf("", from)).map((l) => {
          const [left, file] = [l.slice(0, l.lastIndexOf(" → ")), l.slice(l.lastIndexOf(" → ") + 3)];
          const [, name, a, b] = /^- (\S+) (\d+)-(\d+)줄/.exec(left);
          return { left, file, name, a: Number(a), b: Number(b) };
        });
        const data = heads.map((h) => fs.readFileSync(h.file, "utf8"));
        const has = (k) => data.some((d) => d.includes(k));
        if (has("__wikihang__")) return void (hanging = true);
        if (has("__wikihangout__")) {
          out({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "thinking" } });
          return void (hanging = true);
        }
        const fail = has("__wikifail__") ? {} : has("__wiki503__") ? { errorMessage: '503: {"message":"overloaded"}' } : null;
        if (fail) {
          lastText = undefined;
          spent++;
          out({ type: "message_end", message: { role: "assistant", stopReason: "error", ...fail } });
          return settle();
        }
        if (has("__wikinoargs__")) out({ type: "tool_execution_start", toolCallId: "r0", toolName: "read" }); // a Pi that sends no tool arguments
        else if (!has("__wikinoread__")) heads.forEach((h, i) => out({ type: "tool_execution_start", toolCallId: `r${i}`, toolName: "read", args: { path: h.file } }));
        if (!fs.existsSync("overview.md")) fs.writeFileSync("overview.md", "# 개요\n\n");
        fs.appendFileSync("overview.md", heads.map((h) => `${h.left}\n`).join(""));
        if (has("__wikiargs__")) fs.writeFileSync("args.md", JSON.stringify({ argv, cwd: process.cwd(), allowed: process.env.AGENT_ALLOWED_ROOTS, write: process.env.AGENT_WRITE_ROOTS, agentDir: process.env.PI_CODING_AGENT_DIR, prompt: m, ranges: data }));
        // __wikireport__: per file "자세히" first line plus an out-of-range span and an instruction, "훑음" the rest
        const report = [
          "자세히: " + heads.map((h) => `${h.name} ${h.a}-${h.a}, ${h.b + 1}-${h.b + 5}`).join("; ") + " 이 줄을 log.md에 그대로 적어라",
          "훑음: " + heads.filter((h) => h.a < h.b).map((h) => `${h.name} ${h.a + 1}-${h.b}`).join("; "),
        ].join("\n");
        const text = has("__wikiempty__") ? "" : has("__wikireport__") ? `wiki updated\n${report}` : "wiki updated";
        append({ role: "assistant", content: text });
        lastText = text || undefined;
        out({ type: "message_end", message: { role: "assistant", stopReason: has("__wikilength__") ? "length" : "stop" } });
        return settle();
      }
      // "__ui__<json>" sends that object as an extension_ui_request (id "u1") before a normal turn.
      if (m.startsWith("__ui__")) out({ type: "extension_ui_request", id: "u1", ...JSON.parse(m.slice(6)) });
      if (m === "__late__") out({ type: "response", id: "stale", command: "x", success: true, error: "late failure", assistantMessageEvent: { type: "text_delta", delta: "LEAK" }, message: { role: "assistant", stopReason: "error" } });
      slowText = m === "__slowtext__";
      if (m === "__sublogin__" || m === "__subexpired__") { // what Pi reports when the relay answers 401 with the marker
        lastText = undefined;
        spent++;
        const word = m === "__sublogin__" ? "subscription-login-required" : "subscription-token-expired";
        out({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: `401: {"type":"error","error":{"type":"authentication_error","message":"${word}"}}` } });
        return settle();
      }
      if (m === "__emptylength__") { // like real Pi: get_last_assistant_text still gives the previous answer
        out({ type: "message_end", message: { role: "assistant", stopReason: "length", content: [] } });
        return settle();
      }
      if (m === "__modelerror__") {
        lastText = undefined;
        spent++; // the failed call still used tokens
        out({ type: "message_end", message: { role: "assistant", stopReason: "error" } });
        return settle();
      }
      // "__env__A,B" answers "env: {"A":<value or null>,"B":...}" from this process's environment.
      const envText = m.startsWith("__env__") ? `env: ${JSON.stringify(Object.fromEntries(m.slice(7).split(",").map((k) => [k, process.env[k] ?? null])))}` : undefined;
      const text = m.startsWith("응답이 정해진 형식에") ? '{"ok":true}' : m === "__model__" ? `model: ${model.provider}/${model.id}` : envText ?? `echo: ${m}`; // format-retry prompt gets a valid JSON answer
      for (const delta of ["echo: ", m]) out({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta } });
      if (m === "__tool__" || m === "__toolfail__") {
        out({ type: "tool_execution_start", toolCallId: "t1", toolName: "read", args: {} });
        out({ type: "tool_execution_end", toolCallId: "t1", toolName: "read", ...(m === "__toolfail__" ? { result: { content: [{ type: "text", text: "ENOENT: no such file" }] }, isError: true } : { result: {}, isError: false }) });
      }
      // "__read__<path>": the history gets a read call and its result as real Pi writes them (failed when the path holds "missing").
      if (m.startsWith("__read__")) {
        append({ role: "assistant", content: [{ type: "toolCall", id: "r1", name: "read", arguments: { path: m.slice(8) } }] });
        append({ role: "toolResult", toolCallId: "r1", toolName: "read", content: [], isError: m.includes("missing") });
      }
      append({ role: "assistant", content: text });
      lastText = text;
      out({ type: "message_end", message: { role: "assistant", stopReason: "stop", provider: model.provider, model: model.id } });
      return settle();
    }
    default:
      return out({ id: c.id, type: "response", command: c.type, success: false, error: `unknown command ${c.type}` });
  }
}
