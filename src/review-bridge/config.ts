import { assertName } from "../shared/names.ts";

export type ReviewRepo = { github: string; repo: string; profile: string; comments: "summary" | "inline" };

export function parseReviewRepos(text: string): ReviewRepo[] {
  const bad = (why: string): never => { throw new Error(`REVIEW_REPOS_FILE: ${why}`); };
  let v: unknown;
  try { v = JSON.parse(text); } catch { return bad("not valid JSON"); }
  if (!Array.isArray(v)) return bad("must be an array");
  const seen = new Set<string>();
  return v.map((it, i) => {
    if (typeof it !== "object" || it === null || Array.isArray(it)) return bad(`item ${i} must be an object`);
    const { github, repo, profile, comments = "summary" } = it as Record<string, unknown>;
    if (typeof github !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(github)) return bad(`item ${i}: github must be owner/repository`);
    if (typeof repo !== "string") return bad(`item ${i}: repo must be a string`);
    try { assertName("repo", repo); } catch (e: any) { return bad(`item ${i}: ${e.message}`); }
    if (typeof profile !== "string") return bad(`item ${i}: profile must be a string`);
    try { assertName("profile", profile); } catch (e: any) { return bad(`item ${i}: ${e.message}`); }
    if (comments !== "summary" && comments !== "inline") return bad(`item ${i}: comments must be "summary" or "inline"`);
    const key = github.toLowerCase();
    if (seen.has(key)) return bad(`duplicate github "${key}"`);
    seen.add(key);
    return { github, repo, profile, comments };
  });
}

export type BridgeEnv = {
  gatewayUrl: string; reviewKey: string; nfsRoot: string; reposFile: string; githubApiUrl: string; githubToken: string;
  webhookSecret?: string; triggerKey?: string; port: number; timeoutSec: number; maxParallel: number;
};

// Messages never echo secret values or the gateway URL.
export function readEnv(env: Record<string, string | undefined>): BridgeEnv {
  const required = ["GATEWAY_URL", "REVIEW_KEY", "NFS_ROOT", "REVIEW_REPOS_FILE", "GITHUB_API_URL", "GITHUB_TOKEN"];
  const missing = required.filter((k) => !env[k]);
  if (missing.length) throw new Error(`missing required environment variables: ${missing.join(", ")}`);
  const webhookSecret = env.GITHUB_WEBHOOK_SECRET || undefined, triggerKey = env.REVIEW_TRIGGER_KEY || undefined;
  if (!webhookSecret && !triggerKey) throw new Error("set GITHUB_WEBHOOK_SECRET or REVIEW_TRIGGER_KEY");
  for (const [name, v] of [["GITHUB_WEBHOOK_SECRET", webhookSecret], ["REVIEW_TRIGGER_KEY", triggerKey]] as const) {
    if (v !== undefined && Buffer.byteLength(v) < 32) throw new Error(`${name} must be at least 32 bytes`);
  }
  const api = env.GITHUB_API_URL!;
  if (!/^https:\/\//.test(api) && !/^http:\/\/(127\.0\.0\.1|localhost)(?![^:/?#])/.test(api)) throw new Error("invalid GITHUB_API_URL");
  const intEnv = (name: string, def: number, min: number, max: number): number => {
    const raw = env[name];
    if (raw === undefined || raw === "") return def;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`invalid ${name}: ${raw}`);
    return n;
  };
  return {
    gatewayUrl: env.GATEWAY_URL!, reviewKey: env.REVIEW_KEY!, nfsRoot: env.NFS_ROOT!, reposFile: env.REVIEW_REPOS_FILE!,
    githubApiUrl: api.replace(/\/+$/, ""), githubToken: env.GITHUB_TOKEN!, webhookSecret, triggerKey,
    port: intEnv("PORT", 8084, 1, 65535), timeoutSec: intEnv("REVIEW_TIMEOUT_SEC", 600, 1, 3600), maxParallel: intEnv("MAX_PARALLEL_REVIEWS", 2, 1, 20),
  };
}
