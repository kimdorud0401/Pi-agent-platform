import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

// The profile's own system prompt as a session started with it: SYSTEM.md (replaces Pi's) and APPEND_SYSTEM.md (added to it).
export type SystemPrompt = { at: string; system?: string; append?: string };

// The two texts of an agent folder and the hash that names them; no hash without a text. linked: one of them is a symlink.
export async function readPromptFiles(agentDir: string): Promise<{ system?: string; append?: string; hash?: string; linked: boolean }> {
  let linked = false;
  const read = async (name: string) => {
    const f = join(agentDir, name), st = await lstat(f).catch((e) => { if (e?.code === "ENOENT") return null; throw e; });
    if (st?.isSymbolicLink()) linked = true;
    return st ? (await readFile(f, "utf8")).trim() || undefined : undefined;
  };
  const system = await read("SYSTEM.md"), append = await read("APPEND_SYSTEM.md");
  if (!system && !append) return { linked };
  return { system, append, linked, hash: createHash("sha256").update(JSON.stringify([system ?? null, append ?? null])).digest("hex").slice(0, 12) };
}

// Which text answered is only known while it is in place, so each different text is kept once under its hash
// (<usage>/system-prompts/<hash>.json; the gateway shows it beside the answer ratings). Returns the hash, or undefined for a profile
// without a system prompt. agentDir: the run copy before the platform's blocks are written into it. Never fails a session start.
export async function keepSystemPrompt(usageDir: string, agentDir: string, log?: (m: string) => void): Promise<string | undefined> {
  try {
    const { system, append, hash, linked } = await readPromptFiles(agentDir);
    if (!hash) return undefined;
    if (linked) return hash; // may point outside the profile: the admin screen does not show such a file, so no copy of it either
    const dir = join(usageDir, "system-prompts"), file = join(dir, `${hash}.json`), tmp = `${file}.${randomUUID()}.tmp`;
    try {
      if (await lstat(file).then(() => true, () => false)) return hash;
      await mkdir(dir, { recursive: true, mode: 0o750 });
      try {
        await writeFile(tmp, JSON.stringify({ at: new Date().toISOString(), system, append } satisfies SystemPrompt));
        await rename(tmp, file); // two servers at once write the same text
      } catch (e) { await rm(tmp, { force: true }).catch(() => {}); throw e; }
    } catch (e: any) { log?.(`system prompt ${hash} not kept: ${e?.code ?? "unknown"}`); }
    return hash;
  } catch (e: any) { log?.(`system prompt version unknown: ${e?.code ?? "unknown"}`); return undefined; }
}
