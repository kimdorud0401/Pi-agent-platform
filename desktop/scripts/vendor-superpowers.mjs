// Re-vendors obra/superpowers into desktop/bundled/superpowers: clones the pinned tag into a temp folder, copies the files Pi reads,
// then drops what only serves other agents' harnesses (DELETE and EDITS below). Nothing from the clone is run.
// usage: node desktop/scripts/vendor-superpowers.mjs   (git must be on PATH; to move to a newer tag, change TAG and COMMIT below, run, review the diff)
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "https://github.com/obra/superpowers";
const TAG = "v7.0.2";
const COMMIT = "22f0b463e7a5e579904dd6211a520321035526f7";
const COPY = ["skills", ".pi", "package.json", "LICENSE"]; // what package.json's pi manifest points at (skills, the extension and the file it reads), plus the licence
// Only Pi is served: the tool maps of the other harnesses go, and so do the lines that point at them. pi-tools.md and the Pi extension stay.
const DELETE = ["antigravity", "claude-code", "codex", "gemini", "hermes", "muse"].map((n) => `skills/using-superpowers/references/${n}-tools.md`);
const EDITS = [
  {
    file: "skills/using-superpowers/SKILL.md",
    from: "- Claude Code: `references/claude-code-tools.md`\n- Codex: `references/codex-tools.md`\n- Pi: `references/pi-tools.md`\n- Antigravity: `references/antigravity-tools.md`\n- Hermes Agent: `references/hermes-tools.md`\n- Muse: `references/muse-tools.md`\n",
    to: "- Pi: `references/pi-tools.md`\n",
  },
  {
    file: "skills/writing-skills/SKILL.md",
    from: "**Personal skills live in your runtime's skills directory** (`~/.claude/skills/` on Claude Code) — see [codex-tools.md](../using-superpowers/references/codex-tools.md) or [gemini-tools.md](../using-superpowers/references/gemini-tools.md) for the path on those runtimes. Codex, Copilot CLI, and Gemini CLI all also recognize `~/.agents/skills/` as a cross-runtime alias.\n",
    to: "**Personal skills live in your runtime's skills directory.**\n",
  },
];
const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "bundled", "superpowers");
const die = (msg) => { console.error(`[vendor] ${msg}`); process.exit(1); };
const git = (args, cwd) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) die(`git ${args.join(" ")} failed: ${r.error?.message ?? r.stderr.trim()}`);
  return r.stdout.trim();
};

const tmp = mkdtempSync(path.join(tmpdir(), "vendor-superpowers-"));
try {
  const src = path.join(tmp, "src");
  git(["-c", "core.autocrlf=false", "clone", "--quiet", "--depth", "1", "--branch", TAG, REPO, src]); // autocrlf off: the files must stay byte-identical
  const head = git(["rev-parse", "HEAD"], src);
  if (head !== COMMIT) die(`tag ${TAG} is ${head}, expected ${COMMIT}`);
  rmSync(out, { recursive: true, force: true });
  for (const p of COPY) cpSync(path.join(src, p), path.join(out, p), { recursive: true });
  for (const f of DELETE) {
    if (!existsSync(path.join(out, f))) die(`expected upstream file is gone: ${f}; upstream changed, review DELETE`);
    rmSync(path.join(out, f));
  }
  for (const { file, from, to } of EDITS) {
    const text = readFileSync(path.join(out, file), "utf8");
    if (text.split(from).length !== 2) die(`${file}: the passage to edit is not there exactly once; upstream changed, review EDITS`);
    writeFileSync(path.join(out, file), text.replace(from, () => to));
  }
  for (const f of ["skills/using-superpowers/SKILL.md", "skills/using-superpowers/references/pi-tools.md", ".pi/extensions/superpowers.ts"]) if (!existsSync(path.join(out, f))) die(`${f} is missing`);
  // No link to a deleted file may be left.
  for (const f of DELETE) {
    const r = spawnSync("git", ["grep", "--no-index", "-l", "-F", path.basename(f), "--", "."], { cwd: out, encoding: "utf8" });
    if (r.status !== 0 && r.status !== 1) die(`git grep failed (${r.status ?? r.error?.message}): ${(r.stderr ?? "").trim()}`); // exit 1 = no match
    if (r.status === 0) die(`${path.basename(f)} is still mentioned in: ${r.stdout.trim()}`);
  }
  writeFileSync(path.join(out, "SOURCE.md"), `# superpowers (vendored)

- Repository: ${REPO}
- Tag: ${TAG}
- Commit: ${COMMIT}
- Copied on: ${new Date().toISOString().slice(0, 10)}
- Script: desktop/scripts/vendor-superpowers.mjs (re-run it to refresh)
- Copied: ${COPY.join(", ")} (a subset of the repository; no docs, tests, hooks or other tools' files)
- Modifications: six files deleted and two passages edited (listed below), nothing else; everything else is byte-identical to the tag. Other mentions of other agents remain (e.g. skills/writing-skills/references/CLAUDE_MD_TESTING.md, skills/brainstorming/visual-companion.md, the Claude Code mention in .pi/extensions/superpowers.ts).
- Deleted files:
${DELETE.map((f) => `  - ${f}`).join("\n")}
- Edited passages (the exact text is EDITS in the script):
  - skills/using-superpowers/SKILL.md, "Platform Adaptation": the list keeps only the Pi line; the Claude Code, Codex, Antigravity, Hermes Agent and Muse lines are removed.
  - skills/writing-skills/SKILL.md, line 12: the Claude Code path, the links to codex-tools.md and gemini-tools.md and the sentence on Codex, Copilot CLI and Gemini CLI are removed; the first sentence stays.
- Kept as it is: .pi/extensions/superpowers.ts and what it reads (skills/using-superpowers/SKILL.md), skills/using-superpowers/references/pi-tools.md, and skills/diagnosing-superpowers (it works from whatever session history the harness exposes, not one harness's logs).
`);
  console.log(`[vendor] written to ${out}`);
} finally { rmSync(tmp, { recursive: true, force: true }); }
