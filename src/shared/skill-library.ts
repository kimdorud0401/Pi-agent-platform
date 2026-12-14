import { access, constants, lstat, opendir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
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

// The run copy's agent/skills (hand-placed skills), passed with --skill since --no-skills stops Pi finding it; null unless a real folder.
export const handSkills = async (agentDir: string): Promise<string | null> => {
  const d = join(agentDir, "skills");
  return (await lstat(d).catch(() => null))?.isDirectory() ? d : null;
};
