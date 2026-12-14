// Peak gateway memory (RSS) while one skill of exactly --mib MiB is uploaded (PUT /v1/admin/skills/bench-skill). No agent server.
// The gateway runs in this process and samples rss every 20 ms; a child process (this script with --client) sends the upload.
// --src points at another checkout (e.g. the base commit) so the same script measures before and after.
// Usage: node tools/bench/skill-upload-mem.mjs [--src <repo root>] --mib <2|50>  ->  {"src","mib","status","baseRssMiB","peakRssMiB"}
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { chmod, readdir, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

const MiB = 1_048_576;
const { values } = parseArgs({ options: { src: { type: "string" }, mib: { type: "string" }, client: { type: "boolean" } }, allowPositionals: true, strict: false });

if (values.client) {
  const [url, key, mib] = process.argv.slice(process.argv.indexOf("--client") + 1);
  const total = Number(mib) * MiB, chunk = Number(mib) <= 2 ? MiB : 10 * MiB;
  const md = Buffer.from("---\nname: bench-skill\ndescription: upload memory bench\n---\nbody\n");
  const files = [{ path: "SKILL.md", content: md.toString("base64") }];
  for (let left = total - md.length, i = 0; left > 0; left -= chunk, i++) files.push({ path: `data/f${i}.bin`, content: Buffer.alloc(Math.min(chunk, left), 120).toString("base64") });
  const r = await fetch(`${url}/v1/admin/skills/bench-skill`, { method: "PUT", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ files }) }).catch((e) => ({ status: `error ${e.cause?.code ?? e.message}` }));
  console.log(r.status);
  process.exit(0);
}

const src = path.resolve(values.src ?? path.join(import.meta.dirname, "../.."));
const mib = Number(values.mib);
if (!(mib > 0)) throw new Error("--mib <n> is required");
const load = (f) => import(pathToFileURL(path.join(src, f)).href);
const { buildGateway } = await load("src/gateway/http.ts");
const { KeyStore } = await load("src/gateway/keys.ts");
const { UserStore } = await load("src/gateway/users.ts");
const { paths } = await load("src/shared/paths.ts");

const root = mkdtempSync(path.join(tmpdir(), "skill-upload-mem-"));
// Installed skills may be read-only (folders 0o555): give folders write permission back before removing.
const unlock = async (d) => { for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) if (e.isDirectory()) await unlock(path.join(d, e.name)); if ((await lstat(d).catch(() => null))?.isDirectory()) await chmod(d, 0o755).catch(() => {}); };
let gw;
try {
  const nfsRoot = path.join(root, "nfs"), logRoot = path.join(root, "logs");
  const p = paths(nfsRoot, logRoot);
  const key = (await new KeyStore(path.join(p.authDir, "keys.json")).issue({ subject: "bench", profiles: [], admin: true })).key;
  gw = buildGateway({ nfsRoot, logRoot, internalToken: "bench", keys: new KeyStore(path.join(p.authDir, "keys.json")), users: new UserStore(path.join(p.authDir, "users.json"), []) });
  await gw.listen({ port: 0, host: "127.0.0.1" });
  const url = `http://127.0.0.1:${gw.server.address().port}`;
  global.gc?.();
  await new Promise((r) => setTimeout(r, 200));
  const rss = () => process.memoryUsage().rss / MiB;
  const base = rss();
  let peak = base;
  const timer = setInterval(() => { peak = Math.max(peak, rss()); }, 20);
  const child = spawn(process.execPath, [import.meta.filename, "--client", url, key, String(mib)], { stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  await new Promise((r) => child.once("exit", r));
  clearInterval(timer);
  peak = Math.max(peak, rss());
  const s = out.trim();
  console.log(JSON.stringify({ src, mib, status: /^\d+$/.test(s) ? Number(s) : s, baseRssMiB: Math.round(base), peakRssMiB: Math.round(peak), maxRssMiB: Math.round(process.resourceUsage().maxRSS / 1024) }));
} finally {
  await gw?.close().catch(() => {});
  await unlock(root);
  rmSync(root, { recursive: true, force: true });
}
