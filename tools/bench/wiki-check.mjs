// usage: node wiki-check.mjs <wikiDir> <logDir> <usageDir> <serviceLog>  -> JSON on stdout
import { readdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";

const [wikiDir, logDir, usageDir, serviceLog] = process.argv.slice(2);
if (!serviceLog) { console.error("usage: wiki-check.mjs <wikiDir> <logDir> <usageDir> <serviceLog>"); process.exit(2); }
const list = (d) => { try { return readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)); } catch { return []; } };
const jsonLines = (f) => { try { return readFileSync(f, "utf8").split("\n").flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }); } catch { return []; } };
const rel = (f) => f.slice(wikiDir.length).replace(/^[\\/]/, "").replaceAll("\\", "/");

const mds = list(wikiDir).filter((f) => f.endsWith(".md"));
const pages = mds.filter((f) => rel(f).startsWith("issues/"));
let cites = 0, valid = 0;
for (const f of mds) {
  for (const m of readFileSync(f, "utf8").matchAll(/([\w.\-\/]+\.\w+):(\d+)/g)) {
    cites++;
    const p = join(logDir, m[1]);
    if (!existsSync(p) || !statSync(p).isFile()) continue;
    const b = readFileSync(p);
    let nl = 0;
    for (const c of b) if (c === 10) nl++;
    if (b.length && b[b.length - 1] !== 10) nl++;
    if (+m[2] >= 1 && +m[2] <= nl) valid++;
  }
}

let tokens = 0;
for (const f of list(usageDir).filter((f) => f.endsWith(".jsonl")))
  for (const u of jsonLines(f)) if (u.subject === "log-structurer") tokens += (u.inputTokens || 0) + (u.outputTokens || 0);
const logMB = list(logDir).reduce((s, f) => s + statSync(f).size, 0) / 1048576;

const turns = { turns: 0, tools: 0, rangeCalls: 0, logDirCalls: 0, wikiCalls: 0 };
for (const l of jsonLines(serviceLog)) if (l.msg === "wiki turn") {
  turns.turns++;
  for (const k of ["rangeCalls", "logDirCalls", "wikiCalls"]) turns[k] += l[k] || 0;
  for (const n of Object.values(l.tools ?? {})) turns.tools += Number(n) || 0; // per-tool counts, e.g. { read: 10, grep: 4 }
}
console.log(JSON.stringify({
  issuePages: pages.length, issueList: pages.map(rel).sort(),
  citations: cites, validCitations: valid, validRatio: cites ? valid / cites : null,
  tokens, logMB, tokensPerMB: logMB ? tokens / logMB : null, ...turns,
}, null, 2));
