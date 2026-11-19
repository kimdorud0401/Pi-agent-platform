// #4: read-only view of a profile's Pi extensions/packages (settings.json + agent/extensions/), never follows symlinks.
import { lstat, readdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { FastifyInstance } from "fastify";
import { readJson } from "../shared/json-file.ts";
import { assertName } from "../shared/names.ts";
import { runtimeAtLeast15 } from "../shared/profile.ts";
import type { AdminHelpers } from "./admin.ts";
import { readSettings } from "./pi-settings.ts";

const CAP = 200;
type Entry = { source: string; kind: "npm" | "git" | "local"; installed: boolean | null; warning?: "relative" | "missing" };
const exists = (f: string) => lstat(f).then(() => true, (e) => { if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return false; throw e; });

export function registerExtensions(v1: FastifyInstance, h: AdminHelpers): void {
  const { opts, dirOf, agentFile } = h;

  async function entry(source: string, agentDir: string): Promise<Entry> {
    if (source.startsWith("builtin:")) return { source, kind: "local", installed: null };
    if (source.startsWith("npm:")) {
      const spec = source.slice(4), at = spec.indexOf("@", 1); // a scoped name starts with @, so the version @ is the next one
      const name = at < 0 ? spec : spec.slice(0, at);
      const safe = /^(@[\w.-]+\/)?[\w.-]+$/.test(name) && !name.includes("..");
      return { source, kind: "npm", installed: safe ? await exists(join(agentDir, "npm", "node_modules", name)) : null };
    }
    if (/^(git:|git@|ssh:\/\/|https?:\/\/)/.test(source)) return { source, kind: "git", installed: null };
    if (!isAbsolute(source) && !/^[A-Za-z]:[\\/]/.test(source)) return { source, kind: "local", installed: null, warning: "relative" };
    const installed = await exists(source);
    return { source, kind: "local", installed, ...(installed ? {} : { warning: "missing" as const }) };
  }
  const list = async (v: unknown, agentDir: string) => {
    const out: Entry[] = [];
    for (const x of Array.isArray(v) ? v : []) {
      if (out.length >= CAP) break;
      const s = typeof x === "string" ? x : typeof x?.source === "string" ? x.source : null;
      if (s) out.push(await entry(s, agentDir));
    }
    return out;
  };

  v1.get<{ Params: { name: string } }>("/admin/profiles/:name/extensions", opts(), async (req) => {
    assertName("profile", req.params.name); req.audit = { target: req.params.name };
    const dir = await dirOf(req.params.name);
    const { data } = await readSettings(dir, agentFile);
    const pj = await readJson<any>(join(dir, "profile.json")).catch(() => null);
    const agentDir = join(dir, "agent"), extDir = join(agentDir, "extensions");
    const files: { name: string; kind: "file" | "dir" | "other" }[] = [];
    if ((await lstat(extDir).catch(() => null))?.isDirectory()) {
      for (const d of (await readdir(extDir, { withFileTypes: true })).slice(0, CAP)) files.push({ name: d.name, kind: d.isSymbolicLink() ? "other" : d.isDirectory() ? "dir" : d.isFile() ? "file" : "other" });
    }
    return { autoLoad: pj?.piExtensions !== false && runtimeAtLeast15(pj?.runtimeVersion), files, packages: await list(data.packages, agentDir), extensions: await list(data.extensions, agentDir) };
  });
}
