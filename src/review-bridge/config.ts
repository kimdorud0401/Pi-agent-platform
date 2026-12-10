export type BridgeEnv = {
  gatewayUrl: string; reviewKey: string; nfsRoot: string; reposFile?: string /* unset: the registry review-repos.json */; githubApiUrl: string; githubToken: string;
  webhookSecret?: string; triggerKey?: string; port: number; timeoutSec: number; maxParallel: number;
};

// Messages never echo secret values or the gateway URL.
export function readEnv(env: Record<string, string | undefined>): BridgeEnv {
  const required = ["GATEWAY_URL", "REVIEW_KEY", "NFS_ROOT", "GITHUB_API_URL", "GITHUB_TOKEN"];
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
    gatewayUrl: env.GATEWAY_URL!, reviewKey: env.REVIEW_KEY!, nfsRoot: env.NFS_ROOT!, reposFile: env.REVIEW_REPOS_FILE || undefined,
    githubApiUrl: api.replace(/\/+$/, ""), githubToken: env.GITHUB_TOKEN!, webhookSecret, triggerKey,
    port: intEnv("PORT", 8084, 1, 65535), timeoutSec: intEnv("REVIEW_TIMEOUT_SEC", 600, 1, 3600), maxParallel: intEnv("MAX_PARALLEL_REVIEWS", 2, 1, 20),
  };
}
