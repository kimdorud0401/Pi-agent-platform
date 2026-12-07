import { existsSync, rmSync } from "node:fs";
import path from "node:path";

/**
 * pi-subagents' built-in agent definitions that start another vendor's CLI (runner type external-cli). The package finds its built-in agents by
 * scanning its agents/ folder, so a deleted file just means that agent is not there; nothing else in the package names them as a default.
 */
export const PRUNED_FILES = ["claude-code", "codex-exec", "cursor-agent"].flatMap((n) => [`agents/${n}.md`, `agents/${n}-writer.md`]);

/**
 * Deletes PRUNED_FILES under an installed pi-subagents folder. A file that is already gone is skipped.
 * @param {string} packageDir the folder with the package's package.json (node_modules/pi-subagents)
 * @returns {string[]} the files it deleted
 */
export function pruneSubagents(packageDir) {
  const removed = [];
  for (const f of PRUNED_FILES) {
    const file = path.join(packageDir, f);
    if (existsSync(file)) { rmSync(file); removed.push(f); }
  }
  return removed;
}
