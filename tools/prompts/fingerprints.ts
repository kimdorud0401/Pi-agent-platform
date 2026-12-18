// The fixed prompt texts of the platform, each rendered from fixed reference inputs, and their fingerprints.
//   node tools/prompts/fingerprints.ts            compares with the baseline (exit 1 on a difference)
//   node tools/prompts/fingerprints.ts --record   writes the baseline (npm run prompts:record)
// A text that takes inputs is rendered with every variant of its wording, so a change in any branch shows.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import askTool from "../../src/agent-server/ask-tool.ts";
import codeTool from "../../src/agent-server/code-tool.ts";
import { NOTE_NO_ANSWER, NOTE_REJECTED } from "../../src/agent-server/confirm-cards.ts";
import delegateTool from "../../src/agent-server/delegate-tool.ts";
import { delegateBlock, TASK_BLOCK } from "../../src/agent-server/orchestration.ts";
import scriptTool from "../../src/agent-server/script-tool.ts";
import { scriptBlock } from "../../src/agent-server/scripts.ts";
import { codeBlock, extraBlock, libraryBlock, lotBlock, MATERIAL_BLOCK } from "../../src/agent-server/session-start.ts";
import { wikiPrompt } from "../../src/log-structurer/wiki.ts";
import { promptFor } from "../../src/review-bridge/review-text.ts";
import { PROMPT_VERSIONS, type PromptName } from "../../src/shared/prompt-versions.ts";

export const BASELINE = path.resolve(import.meta.dirname, "baseline.json");
const SEP = "\n---\n";

// What a tool extension tells the model: its description, its rule lines, and the description of every argument.
function toolTexts(ext: (pi: any) => void): string {
  const tools: any[] = [];
  ext({ registerTool: (t: any) => tools.push(t), on: () => {}, getActiveTools: () => [], setActiveTools: () => {} });
  const args = (v: any, at: string): string[] => v === null || typeof v !== "object" ? [] : [
    ...(typeof v.description === "string" ? [`${at}: ${v.description}`] : []),
    ...Object.entries(v.properties ?? {}).flatMap(([k, x]) => args(x, `${at}.${k}`)),
    ...(v.items ? args(v.items, `${at}[]`) : []),
  ];
  return tools.map((t) => [`${t.name}: ${t.description}`, ...(t.promptGuidelines ?? []), ...args(t.parameters, t.name)].join("\n")).join(SEP);
}

// code_pr is registered only when the profile reads pull requests; the reference has both tools.
function withEnv<T>(name: string, value: string, run: () => T): T {
  const was = process.env[name];
  process.env[name] = value;
  try { return run(); } finally { if (was === undefined) delete process.env[name]; else process.env[name] = was; }
}

export function referenceTexts(): Record<PromptName, string> {
  const range = { file: "a.log", first: 1, last: 9, path: "/ref/ranges/a.log", map: "reference map", system: "EQ1" };
  const wiki = { lot: "REF", logDir: "/ref/logs/REF", pages: ["index.md"], ranges: [range] };
  const item = { name: "manuals", description: "reference category" };
  return {
    lot: lotBlock("/ref/lots", "/ref/logs"),
    library: libraryBlock((["on", "stopped", "none"] as const).map((w) => ({ name: `cat-${w}`, description: "reference category", sourceRoot: "/ref/src", outRoot: "/ref/out", wiki: w }))),
    code: [codeBlock(["r1", "r2"], false), codeBlock(["r1"], true)].join(SEP),
    script: scriptBlock([{ name: "b1", files: [{ name: "check.mjs" }], readme: "reference readme" }, { name: "b2", files: [], readme: "" }] as any, 300),
    extraPaths: extraBlock([{ path: "/ref/a", write: true }, { path: "/ref/b", write: false }]),
    material: MATERIAL_BLOCK,
    delegate: delegateBlock({ maxParallel: 4, maxChildren: 20, taskTimeoutSec: 1800 } as any),
    task: TASK_BLOCK,
    tools: [toolTexts(askTool), toolTexts(delegateTool), toolTexts(scriptTool), withEnv("AGENT_CODE_PR", "1", () => toolTexts(codeTool)), NOTE_REJECTED, NOTE_NO_ANSWER].join(SEP),
    review: promptFor({ repo: "ref-repo", number: 1, base: "main", head: "0".repeat(40) }),
    wiki: [
      wikiPrompt(wiki as any),
      wikiPrompt({ ...wiki, timeline: "reference timeline", replaced: [{ file: "a.log", at: 0 }], warnBlock: true } as any),
      wikiPrompt({ ...wiki, collection: item } as any),
      wikiPrompt({ ...wiki, collection: item, replaced: [{ file: "a.log", at: 0 }] } as any),
    ].join(SEP),
  };
}

export type Baseline = Record<string, { version: number; sha256: string }>;
export function fingerprints(): Baseline {
  const texts = referenceTexts();
  return Object.fromEntries((Object.keys(PROMPT_VERSIONS) as PromptName[]).map((n) => [n, { version: PROMPT_VERSIONS[n], sha256: createHash("sha256").update(texts[n]).digest("hex") }]));
}
export const readBaseline = (): Baseline => JSON.parse(readFileSync(BASELINE, "utf8"));

// One line per text that does not match the baseline, saying what to do about it; empty when all match.
export function problems(now: Baseline, base: Baseline): string[] {
  const out: string[] = [];
  for (const [n, f] of Object.entries(now)) {
    const b = base[n];
    if (!b) out.push(`${n}: not in the baseline. Run "npm run prompts:record".`);
    else if (f.sha256 !== b.sha256 && f.version === b.version) out.push(`${n}: the text changed but its version is still ${f.version}. Raise ${n} in src/shared/prompt-versions.ts, then run "npm run prompts:record".`);
    else if (f.sha256 !== b.sha256 && f.version < b.version) out.push(`${n}: version ${f.version} is below the recorded ${b.version}. A version only goes up.`);
    else if (f.sha256 !== b.sha256) out.push(`${n}: version ${f.version} is not recorded yet (baseline has ${b.version}). Run "npm run prompts:record".`);
    else if (f.version !== b.version) out.push(`${n}: version ${f.version} but the text is the one recorded as ${b.version}. Put the version back, or change the text.`);
  }
  for (const n of Object.keys(base)) if (!now[n]) out.push(`${n}: in the baseline but no longer a prompt. Run "npm run prompts:record".`);
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const now = fingerprints();
  if (process.argv.includes("--record")) {
    // Recording never lowers or reuses a version: that would hide a change behind a number already used.
    const base = (() => { try { return readBaseline(); } catch { return {} as Baseline; } })();
    const bad = problems(now, base).filter((l) => l.includes("still") || l.includes("below") || l.includes("Put the version back"));
    if (bad.length) { console.error(bad.join("\n")); process.exit(1); }
    writeFileSync(BASELINE, JSON.stringify(now, null, 2) + "\n");
    console.log(`recorded ${Object.keys(now).length} prompt fingerprints in ${path.relative(process.cwd(), BASELINE)}`);
  } else {
    const bad = problems(now, readBaseline());
    if (bad.length) { console.error(bad.join("\n")); process.exit(1); }
    console.log("prompt fingerprints match the baseline");
  }
}
