// Re-vendors obra/superpowers into desktop/bundled/superpowers: clones the pinned tag into a temp folder and copies the files Pi reads, unmodified.
// Nothing from the clone is run. usage: node desktop/scripts/vendor-superpowers.mjs   (git must be on PATH; to move to a newer tag, change TAG and COMMIT below, run, review the diff)
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "https://github.com/obra/superpowers";
const TAG = "v7.0.2";
const COMMIT = "22f0b463e7a5e579904dd6211a520321035526f7";
const COPY = ["skills", ".pi", "package.json", "LICENSE"]; // what package.json's pi manifest points at (skills, the extension and the file it reads), plus the licence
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
  writeFileSync(path.join(out, "SOURCE.md"), `# superpowers (vendored)

- Repository: ${REPO}
- Tag: ${TAG}
- Commit: ${COMMIT}
- Copied on: ${new Date().toISOString().slice(0, 10)}
- Script: desktop/scripts/vendor-superpowers.mjs (re-run it to refresh)
- Copied: ${COPY.join(", ")}
- Modifications: none. The files are byte-identical to the tag; only a subset of the repository is copied (no docs, tests, hooks, other tools' files).
`);
  console.log(`[vendor] written to ${out}`);
} finally { rmSync(tmp, { recursive: true, force: true }); }
