import { access, constants, lstat, opendir, readFile } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { readJson } from "./json-file.ts";
import { runtimeAtLeast15 } from "./profile.ts";
import type { Profile } from "./profile.ts";

// The skill library (<NFS>/agent/skill-library/<name>/): the gateway writes it, agent servers and the log structurer hand each assigned folder to Pi with --skill.
export const skillNameOk = (n: unknown): n is string => typeof n === "string" && n.length <= 64 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(n);

// The folder to hand Pi; error is a Korean sentence for the server's log. Files inside are not walked: 2,000 lookups on NFS at every start is the cost this avoids.
export async function readSkill(lib: string, name: string): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  if (!skillNameOk(name)) return { ok: false, error: "스킬 이름이 규칙에 맞지 않습니다" };
  const dir = join(lib, name);
  // lstat: a link would hand Pi (and a container mount) the host path it points to.
  const ds = await lstat(dir).catch((e) => (e?.code === "ENOENT" ? null : String(e?.code ?? "error")));
  if (ds === null) return { ok: false, error: "보관함에 없습니다" };
  if (typeof ds === "string") return { ok: false, error: `스킬 폴더를 읽지 못했습니다(${ds})` };
  if (!ds.isDirectory()) return { ok: false, error: "보관함의 스킬이 폴더가 아닙니다(링크나 파일은 쓰지 않습니다)" };
  const open = await opendir(dir).then((d) => d.close().then(() => ""), (e) => String(e?.code ?? "error"));
  if (open) return { ok: false, error: `스킬 폴더를 읽지 못했습니다(${open})` };
  const md = join(dir, "SKILL.md");
  const ms = await lstat(md).catch((e) => (e?.code === "ENOENT" ? null : String(e?.code ?? "error")));
  if (ms === null) return { ok: false, error: "SKILL.md가 없습니다" };
  if (typeof ms === "string") return { ok: false, error: `SKILL.md를 읽지 못했습니다(${ms})` };
  if (!ms.isFile()) return { ok: false, error: "SKILL.md가 일반 파일이 아닙니다(링크는 쓰지 않습니다)" };
  const read = await access(md, constants.R_OK).then(() => "", (e) => String(e?.code ?? "error"));
  if (read) return { ok: false, error: `SKILL.md를 읽지 못했습니다(${read})` };
  return { ok: true, path: dir };
}

// Library skills a session gets: only Pi 1.5+ takes --skill (below it the profile keeps its copies as before). A hand-edited profile.json may repeat a name.
export const assignedSkills = (profile: Pick<Profile, "runtimeVersion" | "skills">): string[] => (runtimeAtLeast15(profile.runtimeVersion) ? [...new Set(profile.skills)] : []);

// fs.cp filter: leaves out <agentDir>/skills/<name> (and below) for the assigned names, copies the rest. Pi prefers an agent/skills copy of the same name.
export const withoutSkills = (agentDir: string, names: string[]) => (src: string): boolean => {
  const segs = relative(agentDir, src).split(sep);
  return !(segs[0] === "skills" && segs.length > 1 && names.includes(segs[1]!));
};

// Skill roots of Pi packages that <agentDir>/settings.json lists by absolute local path: --no-skills drops a package's skills (Pi 1.5.0 and 1.8.0),
// so the agent server passes these again with --skill; the gateway's packageSkills scans the same roots for the "/" menu. Reads files only, never follows links, never throws.
// shortcut: only absolute local sources (npm:/git:/URL/relative need an install Pi did);
//   manifest `pi.skills` globs and file entries are skipped (plain folders only); at most 20 packages; a bad package is skipped silently.
//   A non-empty `skills` filter: Pi matches its entries as patterns, so only package-relative skill folders written as is (skills/a) are passed, any pattern entry drops the package (note); never more than Pi.
export async function packageSkillRoots(agentDir: string): Promise<{ package: string; roots: string[]; note?: string }[]> {
  const out: { package: string; roots: string[]; note?: string }[] = [];
  const settings = await readJson<any>(join(agentDir, "settings.json")).catch(() => null);
  const entries: unknown[] = Array.isArray(settings?.packages) ? settings.packages : [];
  const isDir = async (f: string) => (await lstat(f).catch(() => null))?.isDirectory() === true;
  const readSmall = async (f: string) => {
    const s = await lstat(f).catch(() => null);
    return s?.isFile() && s.size <= 65_536 ? readFile(f, "utf8").catch(() => "") : "";
  };
  // true when every folder from root down to rel is a real folder (no link on the way)
  const plain = async (root: string, rel: string) => { let cur = root; for (const seg of rel.split(/[\\/]/).filter((x) => x && x !== ".")) { cur = join(cur, seg); if (!(await isDir(cur))) return false; } return true; };
  let pkgs = 0;
  for (const x of entries as any[]) {
    const src = typeof x === "string" ? x : typeof x?.source === "string" ? x.source : "";
    if (!src || /^(\\\\|\/\/)/.test(src) || !(isAbsolute(src) || /^[A-Za-z]:[\\/]/.test(src)) || !(await isDir(src))) continue; // UNC paths: never touch network shares
    if (++pkgs > 20) break;
    const obj = typeof x === "object";
    if (obj && ((Array.isArray(x.skills) && x.skills.length === 0) || (x.autoload === false && !(Array.isArray(x.skills) && x.skills.length)))) continue;
    let manifest: any = null;
    try { manifest = JSON.parse(await readSmall(join(src, "package.json"))); } catch { /* no manifest: conventional folder */ }
    // Like Pi: a string entry whose manifest lists any resource type but not skills loads no skills (no `skills/` fallback).
    if (!obj && manifest?.pi?.skills === undefined && ["extensions", "skills", "prompts", "themes"].some((k) => manifest?.pi?.[k] !== undefined)) continue;
    const declared: unknown = manifest?.pi?.skills;
    const roots: string[] = [];
    for (const r of Array.isArray(declared) ? declared : ["skills"]) {
      if (typeof r !== "string" || /[*?[\]{}!+]/.test(r)) continue;
      const rel = relative(src, resolve(src, r));
      if (rel.startsWith("..") || isAbsolute(rel) || !(await plain(src, rel))) continue;
      roots.push(join(src, rel));
    }
    const filter: unknown[] = obj && Array.isArray(x.skills) ? x.skills : [];
    let picked = roots, note: string | undefined;
    if (filter.length) {
      picked = [];
      if (!filter.every((e) => typeof e === "string" && !/^[!+\-#]|[*?[\]{}()]/.test(e))) note = "skills 거르기에 패턴이 있어 이 패키지의 스킬은 싣지 않습니다";
      else {
        const dropped: string[] = [];
        for (const e of filter as string[]) {
          const rel = relative(src, resolve(src, e)), p = join(src, rel);
          const md = e.trim() ? await lstat(join(p, "SKILL.md")).catch(() => null) : null; // an empty entry would resolve to the package folder itself
          if (md?.isFile() && rel.split(sep).join("/") === e && roots.some((r) => p === r || p.startsWith(r + sep)) && (await plain(src, rel))) picked.push(p);
          else dropped.push(JSON.stringify(e));
        }
        if (dropped.length) note = `skills 거르기의 다음 항목은 스킬 폴더로 찾지 못해 싣지 않습니다: ${dropped.join(", ")}`;
      }
    }
    out.push({ package: typeof manifest?.name === "string" && manifest.name ? manifest.name.slice(0, 100) : basename(src), roots: picked, ...(note ? { note } : {}) });
  }
  return out;
}

// The run copy's agent/skills (hand-placed skills), passed with --skill since --no-skills stops Pi finding it; null unless a real folder.
export const handSkills = async (agentDir: string): Promise<string | null> => {
  const d = join(agentDir, "skills");
  return (await lstat(d).catch(() => null))?.isDirectory() ? d : null;
};
