// Re-vendors obra/superpowers into desktop/bundled/superpowers: clones the pinned tag into a temp folder, copies skills/ and LICENSE,
// adds `disable-model-invocation: true` to every SKILL.md front matter, writes package.json and SOURCE.md. Nothing from the clone is run.
// usage: node desktop/scripts/vendor-superpowers.mjs   (git must be on PATH; to move to a newer tag, change TAG and COMMIT below, run, review the diff)
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "https://github.com/obra/superpowers";
const TAG = "v7.0.2";
const COMMIT = "22f0b463e7a5e579904dd6211a520321035526f7";
const LINE = "disable-model-invocation: true";
const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "bundled", "superpowers");
const die = (msg) => { console.error(`[vendor] ${msg}`); process.exit(1); };
const git = (args, cwd) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) die(`git ${args.join(" ")} failed: ${r.error?.message ?? r.stderr.trim()}`);
  return r.stdout.trim();
};

/** The SKILL.md text with LINE before the closing --- of its front matter. Throws when the shape is not the plain `---`...`---` one. */
export function patchFrontMatter(text, file = "SKILL.md") {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!m) throw new Error(`${file}: no LF front matter`);
  if (/^disable-model-invocation:/m.test(m[1])) throw new Error(`${file}: already has disable-model-invocation`);
  return `---\n${m[1]}\n${LINE}\n---\n${text.slice(m[0].length)}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const tmp = mkdtempSync(path.join(tmpdir(), "vendor-superpowers-"));
  try {
    const src = path.join(tmp, "src");
    git(["-c", "core.autocrlf=false", "clone", "--quiet", "--depth", "1", "--branch", TAG, REPO, src]); // autocrlf off: the files must stay byte-identical
    const head = git(["rev-parse", "HEAD"], src);
    if (head !== COMMIT) die(`tag ${TAG} is ${head}, expected ${COMMIT}`);
    rmSync(out, { recursive: true, force: true });
    cpSync(path.join(src, "skills"), path.join(out, "skills"), { recursive: true });
    cpSync(path.join(src, "LICENSE"), path.join(out, "LICENSE"));
    let patched = 0;
    for (const d of readdirSync(path.join(out, "skills"), { withFileTypes: true })) {
      const f = path.join(out, "skills", d.name, "SKILL.md");
      if (!d.isDirectory() || !existsSync(f)) continue;
      writeFileSync(f, patchFrontMatter(readFileSync(f, "utf8"), f));
      patched++;
    }
    const up = JSON.parse(readFileSync(path.join(src, "package.json"), "utf8"));
    // Only skills: the Pi extension (./.pi/extensions/superpowers.ts) is not shipped. Upstream's package.json has no license field; LICENSE is MIT.
    const pkg = { name: up.name, version: up.version, description: up.description, keywords: up.keywords, license: "MIT", pi: { skills: ["./skills"] } };
    writeFileSync(path.join(out, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
    writeFileSync(path.join(out, "SOURCE.md"), `# superpowers (vendored)

- Repository: ${REPO}
- Tag: ${TAG}
- Commit: ${COMMIT}
- Copied on: ${new Date().toISOString().slice(0, 10)}
- Script: desktop/scripts/vendor-superpowers.mjs (re-run it to refresh)
- Copied: skills/ (all files), LICENSE (MIT)
- package.json: rewritten; keeps name, version, description, keywords; adds license "MIT"; the pi manifest declares only \`"skills": ["./skills"]\` (no extensions)
- Modification: each skills/*/SKILL.md has the line \`${LINE}\` added at the end of its front matter, so Pi leaves the skills out of the prompt and the user runs them with /skill:<name>. Nothing else in those files is changed.
`);
    console.log(`[vendor] ${patched} SKILL.md patched, written to ${out}`);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
