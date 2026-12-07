// Dev mode: after `npm ci` in desktop/bundled/pi-subagents, removes the same built-in agents the installer build removes (desktop/lib/prune-subagents.mjs).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pruneSubagents } from "../lib/prune-subagents.mjs";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "bundled", "pi-subagents", "node_modules", "pi-subagents");
console.log(`[prune] removed: ${pruneSubagents(dir).join(", ") || "nothing (already pruned or not installed)"}`);
