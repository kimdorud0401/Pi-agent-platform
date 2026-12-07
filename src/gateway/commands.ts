import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { readJson } from "../shared/json-file.ts";
import { assertName } from "../shared/names.ts";
import type { paths } from "../shared/paths.ts";
import { runtimeAtLeast15 } from "../shared/profile.ts";
import { fail } from "./ops.ts";
import { listPrompts } from "./prompts.ts";
import { packageSkills, parseSkillMd } from "./skills.ts";

type Cmd = { name: string; description: string; kind: "prompt" | "skill" };

// Names for the chat "/" menu, no bodies. A chat caller may read it for a profile they hold (or admin).
// shortcut: reads files only. Skills of local-path packages are listed (packageSkills); package prompts and commands registered by extensions are not; use Pi RPC get_commands if those matter.
export function registerCommands(v1: FastifyInstance, p: ReturnType<typeof paths>): void {
  v1.get<{ Params: { profile: string } }>("/profiles/:profile/commands", async (req) => {
    const { profile } = req.params;
    assertName("profile", profile);
    const c = req.caller!;
    if (!c.admin && !c.profiles.includes(profile)) throw fail(403, "profile not allowed");
    req.audit = { profile };
    const dir = p.profileDir(profile);
    const pj = await readJson<any>(join(dir, "profile.json")).catch(() => null);
    if (!pj) throw fail(404, `profile "${profile}" not found`);
    if (!runtimeAtLeast15(pj.runtimeVersion)) return [];
    const own = new Set<string>();
    const out: Cmd[] = (await listPrompts(dir, false)).map((x) => ({ name: x.name, description: x.description, kind: "prompt" }));
    const root = join(dir, "agent", "skills");
    if ((await lstat(root).catch(() => null))?.isDirectory()) {
      for (const e of (await readdir(root, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (!e.isDirectory()) continue; // Dirent does not follow links: a symlinked skill folder is skipped
        const f = join(root, e.name, "SKILL.md");
        if (!(await lstat(f).catch(() => null))?.isFile()) continue;
        const sm = parseSkillMd(await readFile(f, "utf8").catch(() => ""));
        if (sm.ok) own.add(sm.name), out.push({ name: `skill:${sm.name}`, description: sm.description.slice(0, 200), kind: "skill" });
      }
    }
    // A container profile does not mount the host package path, so Pi cannot load these.
    for (const k of pj.isolation === "container" ? [] : await packageSkills(dir, own)) out.push({ name: `skill:${k.name}`, description: k.description, kind: "skill" });
    return out;
  });
}
