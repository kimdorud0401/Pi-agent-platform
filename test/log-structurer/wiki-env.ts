// Test helpers: a lot-wiki profile on a temporary NFS and a wiki runner whose Pi is test/fixtures/fake-pi.mjs.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createWiki, type WikiConfig } from "../../src/log-structurer/wiki.ts";

export const FAKE_PI = path.resolve(import.meta.dirname, "../fixtures/fake-pi.mjs");

export async function writeProfile(nfsRoot: string, name = "lot-wiki", runtimeVersion = "1.5.2", subscriptionRefs: string[] = []): Promise<void> {
  const dir = path.join(nfsRoot, "agent", "profiles", name);
  await mkdir(path.join(dir, "agent"), { recursive: true });
  await writeFile(path.join(dir, "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion, model: "internal/m", ...(subscriptionRefs.length ? { subscriptionRefs } : {}) }));
  await writeFile(path.join(dir, "agent", "models.json"), JSON.stringify({ providers: { internal: { baseUrl: "http://127.0.0.1:1/v1", api: "openai-completions", apiKey: "none", models: [{ id: "m" }] } } }));
}

export function fakeWiki(nfsRoot: string, logRoot: string, runDir: string, over: Partial<WikiConfig> = {}) {
  return createWiki({ nfsRoot, logRoot, profile: "lot-wiki", runDir, timeoutSec: 10, maxConcurrent: 4, instanceId: "test", log: () => {}, cliPathFor: () => FAKE_PI, ...over });
}

export const readLines = async (file: string): Promise<string[]> => {
  try {
    return (await readFile(file, "utf8")).split("\n").filter(Boolean);
  } catch {
    return [];
  }
};
