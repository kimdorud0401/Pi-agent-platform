// Lot wiki eval runner (docs/log-eval-sample.md). Usage: node lot-wiki-run.mts <repoRoot> <old|new> <logsDir> <outDir>
// env: PI_CLI (required), WIKI_MODEL, WIKI_RUNTIME, PI_AUTH (auth.json to copy in; skipped if missing)
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
const [repo, mode, logsDir, out] = process.argv.slice(2);
const imp = (p: string) => import(pathToFileURL(path.join(repo, p)).href);
const { openLot } = await imp("src/log-structurer/lot.ts");
const { createWiki } = await imp("src/log-structurer/wiki.ts");
const { paths } = await imp("src/shared/paths.ts");

rmSync(out, { recursive: true, force: true });
const nfsRoot = path.join(out, "nfs"), logRoot = path.join(out, "logs"), runDir = path.join(out, "run");
const p = paths(nfsRoot, logRoot);
const prof = p.profileDir("lot-wiki");
mkdirSync(path.join(prof, "agent"), { recursive: true });
writeFileSync(path.join(prof, "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: process.env.WIKI_RUNTIME ?? "1.5.0", model: process.env.WIKI_MODEL ?? "openai-codex/gpt-5.6-luna" }));
const authCopy = path.join(prof, "agent", "auth.json");
const authSrc = process.env.PI_AUTH ?? path.join(os.homedir(), ".pi", "agent", "auth.json");
if (existsSync(authSrc)) copyFileSync(authSrc, authCopy);
cpSync(logsDir, p.lotLogs("L1"), { recursive: true });
const svcLog = path.join(out, "service.log");
const log = (o: Record<string, unknown>) => appendFileSync(svcLog, JSON.stringify({ at: new Date().toISOString(), ...o }) + "\n");
try {
  const w = createWiki({ nfsRoot, logRoot, profile: "lot-wiki", runDir, timeoutSec: mode === "old" ? 600 : 1800, maxConcurrent: 1, instanceId: "r5-" + mode, log, cliPathFor: () => process.env.PI_CLI! });
  const common = { nfsRoot, logRoot, passBudgetMs: 3_600_000, tailSettleMs: 0, idleStopMs: 86_400_000, now: Date.now, log };
  const cfg = mode === "old" ? { ...common, chunkChars: 24_000, encoding: "utf-8" } : { ...common, rangeBytes: 2 << 20, encodings: ["utf-8", "euc-kr"] };
  const lot = await openLot(cfg, { wiki: w, systemOf: () => null, mayWrite: () => true }, "L1");
  const t = Date.now();
  let fails = 0;
  for (let i = 0; i < 80; i++) {
    const r = await lot.pass();
    console.log(JSON.stringify({ pass: i, ...r, sec: Math.round((Date.now() - t) / 1000) }));
    if (r.failed) { if (++fails >= 4) break; } else fails = 0;
    if (!r.failed && r.backlogBytes === 0) break;
  }
} finally {
  rmSync(authCopy, { force: true }); // never leave the login copy behind
}
