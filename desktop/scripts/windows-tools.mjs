// Collects desktop/stage/windows: rg.exe and fd.exe (Pi's grep and find tools run them) with their licences, from the archives of desktop/windows-tools.json. Called by dist.mjs.
// Both need only DLLs every Windows 10 has (no Visual C++ runtime); look again with a PE viewer when a version changes.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { unpack } from "../lib/unpack.mjs";
import { pinnedFiles } from "./pinned-files.mjs";

/** @param {{ desktop: string, stage: string }} o */
export function stageWindowsTools({ desktop, stage }) {
  const listFile = path.join(desktop, "windows-tools.json"), out = path.join(stage, "windows");
  for (const p of pinnedFiles(JSON.parse(readFileSync(listFile, "utf8")), { listName: "windows-tools.json" })) {
    const inside = unpack(p.file, readFileSync(p.file));
    for (const [to, from] of Object.entries(p.files)) {
      const data = inside.get(from);
      if (!data) throw new Error(`${p.url} has no ${from}`);
      mkdirSync(path.dirname(path.join(out, to)), { recursive: true });
      writeFileSync(path.join(out, to), data);
    }
  }
  copyFileSync(listFile, path.join(out, "packages.json")); // where the copies came from
}
