import { join } from "node:path";
import { readJson } from "./json-file.ts";

// The first "/" splits provider from id (model ids may contain "/"). null when either part is empty.
export function splitRef(ref: string): { provider: string; id: string } | null {
  const i = ref.indexOf("/");
  if (i <= 0 || i === ref.length - 1) return null;
  return { provider: ref.slice(0, i), id: ref.slice(i + 1) };
}

// "provider/modelId" for every model entry in <agentDir>/models.json (a provider without a models array contributes none). Missing or invalid file → [].
export async function listModelRefs(agentDir: string): Promise<string[]> {
  const data = await readJson<any>(join(agentDir, "models.json")).catch(() => null);
  const providers = data?.providers;
  if (!providers || typeof providers !== "object" || Array.isArray(providers)) return [];
  const out: string[] = [];
  for (const [name, prov] of Object.entries<any>(providers)) {
    if (!Array.isArray(prov?.models)) continue;
    for (const m of prov.models) if (typeof m?.id === "string" && m.id !== "") out.push(`${name}/${m.id}`);
  }
  return out;
}
