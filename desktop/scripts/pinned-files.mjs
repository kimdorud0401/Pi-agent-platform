// Files an installer is built from that are not npm packages: each is named by its address and sha256, downloaded once and kept in the user's cache folder. Needs curl (part of Windows 10 and of RHEL).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

/**
 * The entries with `file`, the local copy. Throws when a download fails or a file is not the one its sha256 names.
 * @template {{ url: string, sha256: string }} T
 * @param {T[]} list
 * @param {{ listName: string, cache?: string }} o listName: the list's file name, for the messages
 * @returns {(T & { file: string })[]}
 */
export function pinnedFiles(list, { listName, cache = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "magenta-cowork-dist") }) {
  mkdirSync(cache, { recursive: true });
  const want = list.map((p) => ({ ...p, file: path.join(cache, `${p.sha256.slice(0, 12)}-${path.posix.basename(p.url)}`) }));
  const get = want.filter((p) => !existsSync(p.file));
  if (get.length) {
    const r = spawnSync("curl", ["-fsSL", "--fail-early", "--retry", "3", ...get.flatMap((p) => ["-o", `${p.file}.part`, p.url])], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`a download of ${listName} failed: ${r.error?.message ?? r.stderr}`);
  }
  for (const p of get) {
    if (sha256(`${p.file}.part`) !== p.sha256) { rmSync(`${p.file}.part`); throw new Error(`${p.url} is not the file ${listName} names (sha256)`); }
    renameSync(`${p.file}.part`, p.file);
  }
  for (const p of want) if (sha256(p.file) !== p.sha256) throw new Error(`${p.file} was changed after the download; delete it`);
  return want;
}
