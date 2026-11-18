import { randomUUID } from "node:crypto";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";

export async function readJson<T>(file: string): Promise<T | null> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (e: any) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
  return JSON.parse(text) as T;
}

// Temp file in the same folder so rename is atomic; unique name because several servers share NFS.
export async function writeJson(file: string, value: unknown): Promise<void> {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(value, null, 2));
    // Windows refuses to replace a file that a reader has open at that instant (EPERM/EACCES/EBUSY); readers close within ms, so retry up to 10 times (11 attempts, at most 550 ms).
    for (let i = 0; ; i++) {
      try { await rename(tmp, file); break; } catch (e: any) {
        if (process.platform !== "win32" || i >= 10 || !["EPERM", "EACCES", "EBUSY"].includes(e?.code)) throw e;
        await new Promise((r) => setTimeout(r, 10 * (i + 1)));
      }
    }
  } catch (e) {
    await unlink(tmp).catch(() => {});
    throw e;
  }
}
