import os from "node:os";
import { createModel } from "./model.ts";
import { Structurer } from "./service.ts";

const env = process.env;
const fail = (msg: string): never => { console.error(msg); process.exit(1); };
const missing = ["NFS_ROOT", "LOG_ROOT", "MODEL_BASE_URL", "MODEL_ID"].filter((k) => !env[k]);
if (missing.length) fail(`missing required environment variables: ${missing.join(", ")}`);
const intEnv = (name: string, def: number, max = Number.MAX_SAFE_INTEGER): number => {
  const raw = env[name];
  if (raw === undefined || raw === "") return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > max) fail(`${name} must be an integer between 1 and ${max}, got "${raw}"`);
  return n;
};
const encoding = env.LOG_ENCODING || "utf-8";
try { new TextDecoder(encoding); } catch { fail(`LOG_ENCODING is not a supported encoding: "${encoding}"`); }
const scanMs = intEnv("SCAN_INTERVAL_SEC", 60, 86_400) * 1000;
const log = (o: Record<string, unknown>) => console.log(JSON.stringify({ time: new Date().toISOString(), ...o }));

// 모델 클라이언트는 프로세스에 하나만 둔다(동시 요청 상한이 인스턴스 단위다)
const model = createModel({
  baseUrl: env.MODEL_BASE_URL!, model: env.MODEL_ID!, apiKey: env.MODEL_API_KEY || undefined,
  timeoutMs: intEnv("MODEL_TIMEOUT_SEC", 120, 86_400) * 1000, maxConcurrent: intEnv("MODEL_MAX_CONCURRENT", 4, 1000),
});
const svc = new Structurer({
  nfsRoot: env.NFS_ROOT!, logRoot: env.LOG_ROOT!, chunkChars: intEnv("CHUNK_CHARS", 24_000), encoding,
  summaryCapBytes: intEnv("SUMMARY_MAX_BYTES", 4096), passBudgetMs: scanMs, tailSettleMs: scanMs * 5,
  idleStopMs: intEnv("IDLE_STOP_DAYS", 7, 36_500) * 86_400_000, now: Date.now, log,
  instanceId: env.INSTANCE_ID || `${os.hostname()}-${process.pid}`, model, scanMs,
  idleScanMs: intEnv("IDLE_SCAN_SEC", 3600, 86_400 * 30) * 1000, leaseTtlMs: 30_000, renewMs: 10_000, maxLots: intEnv("MAX_LOTS", 100),
});
try { await svc.start(); } catch (e) { fail(`start failed: ${(e as Error).message}`); }
log({ msg: "log structurer started" });

let closing = false;
const shutdown = async () => {
  if (closing) process.exit(1); // 두 번째 신호는 기다리지 않는다
  closing = true;
  await svc.stop();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
