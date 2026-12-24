import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

// The profile's own prompt texts as a session started with them: SYSTEM.md (replaces Pi's), APPEND_SYSTEM.md (added to it) and
// MESSAGE.md (the message guide, put before each message by session-runner.ts).
export type SystemPrompt = { at: string; system?: string; append?: string; message?: string };

async function readText(f: string, onLink?: () => void): Promise<string | undefined> {
  const st = await lstat(f).catch((e) => { if (e?.code === "ENOENT") return null; throw e; });
  if (st?.isSymbolicLink()) onLink?.();
  return st ? (await readFile(f, "utf8")).trim() || undefined : undefined;
}
export const readMessageGuide = (agentDir: string, onLink?: () => void) => readText(join(agentDir, "MESSAGE.md"), onLink);

// The texts of an agent folder and the hash that names them; no hash without a text. linked: one of them is a symlink.
export async function readPromptFiles(agentDir: string): Promise<{ system?: string; append?: string; message?: string; hash?: string; linked: boolean }> {
  let linked = false;
  const read = (name: string) => readText(join(agentDir, name), () => { linked = true; });
  const system = await read("SYSTEM.md"), append = await read("APPEND_SYSTEM.md");
  const message = await readMessageGuide(agentDir, () => { linked = true; });
  if (!system && !append && !message) return { linked };
  // Without a message guide the hash is the one from before guides existed, so older ratings and usage lines keep their group.
  const texts = [system ?? null, append ?? null, ...(message ? [message] : [])];
  return { system, append, message, linked, hash: createHash("sha256").update(JSON.stringify(texts)).digest("hex").slice(0, 12) };
}

// Which text answered is only known while it is in place, so each different text is kept once under its hash
// (<usage>/system-prompts/<hash>.json; the gateway shows it beside the answer ratings). Returns the hash, or undefined for a profile
// without a system prompt. agentDir: the run copy before the platform's blocks are written into it. Never fails a session start.
export async function keepSystemPrompt(usageDir: string, agentDir: string, log?: (m: string) => void): Promise<string | undefined> {
  try {
    const { system, append, message, hash, linked } = await readPromptFiles(agentDir);
    if (!hash) return undefined;
    if (linked) return hash; // may point outside the profile: the admin screen does not show such a file, so no copy of it either
    const dir = join(usageDir, "system-prompts"), file = join(dir, `${hash}.json`), tmp = `${file}.${randomUUID()}.tmp`;
    try {
      if (await lstat(file).then(() => true, () => false)) return hash;
      await mkdir(dir, { recursive: true, mode: 0o750 });
      try {
        await writeFile(tmp, JSON.stringify({ at: new Date().toISOString(), system, append, message } satisfies SystemPrompt));
        await rename(tmp, file); // two servers at once write the same text
      } catch (e) { await rm(tmp, { force: true }).catch(() => {}); throw e; }
    } catch (e: any) { log?.(`system prompt ${hash} not kept: ${e?.code ?? "unknown"}`); }
    return hash;
  } catch (e: any) { log?.(`system prompt version unknown: ${e?.code ?? "unknown"}`); return undefined; }
}
