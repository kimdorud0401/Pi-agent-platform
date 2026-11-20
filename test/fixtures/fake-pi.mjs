// Fake `pi --mode rpc`: just enough of the protocol for adapter tests.
// Magic prompts: __crash__ exits 1, __hang__ never settles (abort settles it unless the id has "ignoreabort"),
// __reject__ makes prompt fail, __handled__ returns disposition handled, __late__ emits a stray late response,
// __modelerror__ ends with stopReason "error" and no text, __model__ answers "model: <provider>/<id>" (the current model).
// Lot wiki prompts have their own markers (see the "[로그 묶음]" branch below).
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
const messages = [];
let file;
let hanging = false;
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
    case "abort":
      ok("abort");
      if (hanging && !ignoreAbort) {
        hanging = false;
        settle();
      }
      return;
    case "prompt": {
      const m = c.message;
      if (m === "__crash__") process.exit(1);
      if (m === "__reject__") return out({ id: c.id, type: "response", command: "prompt", success: false, error: "prompt rejected" });
      if (m === "__handled__") return ok("prompt", { disposition: "handled" });
      ok("prompt");
      append({ role: "user", content: m });
      if (m === "__hang__") return void (hanging = true);
      // Lot wiki prompts (they carry "[로그 묶음]"): markers inside the log lines pick the behaviour; a normal chunk
      // appends its header line to overview.md in the cwd (the wiki folder), __wikiargs__ also dumps argv and the guard env to args.md.
      // history.md gets "<conversation length> <pid>" per wiki prompt (1 = fresh conversation; same pid = same process).
      // Markers: __wikihang__ hangs silently, __wikihangout__ streams some text then hangs, __wikifail__ errors without a message,
      // __wiki503__ errors with "503: ...", __wikiempty__ stops with no text, __wikilength__ stops with stopReason "length".
      if (m.includes("[로그 묶음]")) {
        fs.appendFileSync("history.md", `${messages.length} ${process.pid}\n`);
        if (m.includes("__wikihang__")) return void (hanging = true);
        if (m.includes("__wikihangout__")) {
          out({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "thinking" } });
          return void (hanging = true);
        }
        const fail = m.includes("__wikifail__") ? {} : m.includes("__wiki503__") ? { errorMessage: '503: {"message":"overloaded"}' } : null;
        if (fail) {
          lastText = undefined;
          spent++;
          out({ type: "message_end", message: { role: "assistant", stopReason: "error", ...fail } });
          return settle();
        }
        out({ type: "tool_execution_start", toolCallId: "w1", toolName: "read", args: { path: "overview.md" } });
        const head = m.split("\n").find((l) => l.startsWith("[로그 묶음]"));
        if (!fs.existsSync("overview.md")) fs.writeFileSync("overview.md", "# 개요\n\n");
        fs.appendFileSync("overview.md", `- ${head}\n`);
        if (m.includes("__wikiargs__")) fs.writeFileSync("args.md", JSON.stringify({ argv, cwd: process.cwd(), allowed: process.env.AGENT_ALLOWED_ROOTS, write: process.env.AGENT_WRITE_ROOTS, agentDir: process.env.PI_CODING_AGENT_DIR, prompt: m }));
        const text = m.includes("__wikiempty__") ? "" : "wiki updated";
        append({ role: "assistant", content: text });
        lastText = text || undefined;
        out({ type: "message_end", message: { role: "assistant", stopReason: m.includes("__wikilength__") ? "length" : "stop" } });
        return settle();
      }
      if (m === "__late__") out({ type: "response", id: "stale", command: "x", success: true, error: "late failure", assistantMessageEvent: { type: "text_delta", delta: "LEAK" }, message: { role: "assistant", stopReason: "error" } });
      slowText = m === "__slowtext__";
      if (m === "__modelerror__") {
        lastText = undefined;
        spent++; // the failed call still used tokens
        out({ type: "message_end", message: { role: "assistant", stopReason: "error" } });
        return settle();
      }
      const text = m.startsWith("응답이 정해진 형식에") ? '{"ok":true}' : m === "__model__" ? `model: ${model.provider}/${model.id}` : `echo: ${m}`; // format-retry prompt gets a valid JSON answer
      for (const delta of ["echo: ", m]) out({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta } });
      if (m === "__tool__") {
        out({ type: "tool_execution_start", toolCallId: "t1", toolName: "read", args: {} });
        out({ type: "tool_execution_end", toolCallId: "t1", toolName: "read", result: {}, isError: false });
      }
      append({ role: "assistant", content: text });
      lastText = text;
      out({ type: "message_end", message: { role: "assistant", stopReason: "stop" } });
      return settle();
    }
    default:
      return out({ id: c.id, type: "response", command: c.type, success: false, error: `unknown command ${c.type}` });
  }
}
