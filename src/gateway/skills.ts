import { randomUUID } from "node:crypto";
import { cp, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { FastifyInstance } from "fastify";
import { readJson, writeJson } from "../shared/json-file.ts";
import { assertName, DEVICE_RE } from "../shared/names.ts";
import type { paths } from "../shared/paths.ts";
import type { AdminHelpers } from "./admin.ts";
import { fanOut, profileLock, profilesUsing } from "./profile-refs.ts";

type Paths = ReturnType<typeof paths>;
const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_FILES = 50, MAX_TOTAL = 2_097_152, MAX_FILE = 1_048_576, MAX_SKILLS = 200;
const MAX_PKGS = 20, MAX_PKG_SKILLS = 100, MAX_MD = 65_536, MAX_DEPTH = 4;
const SEG_RE = /^[A-Za-z0-9._-]{1,100}$/;
const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const bad = (m: string, statusCode = 400) => Object.assign(new Error(m), { statusCode });

export type SkillFile = { path: string; content: string };
export type Parsed = { ok: true; name: string; description: string } | { ok: false; reason: string };

const YAML_HINT = "name·description 값이 YAML로 올바르지 않습니다(값에 ': '나 ' #'가 있거나 @ ` * & ! % { } [ ] , ? | > - 로 시작하면 따옴표로 감싸세요)";
// shortcut: no YAML parser. Accepts the plain subset Pi's YAML parser (yaml package) also accepts and rejects what it rejects
// (tests pin the cases checked against Pi 1.5.2 and 1.8.0, both yaml 2.9.0); upgrade by vendoring the same yaml version if richer front matter is needed.
export function parseSkillMd(text: string): Parsed {
  const t = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (!t.startsWith("---\n")) return { ok: false, reason: "SKILL.md는 --- 로 시작하는 머리말이 필요합니다" };
  const lines = t.slice(4).split("\n");
  const end = lines.indexOf("---");
  if (end < 0) return { ok: false, reason: "SKILL.md 머리말을 닫는 --- 줄이 없습니다" };
  const kv: Record<string, string> = {};
  const seen = new Set<string>();
  let nestable = false; // the previous top-level key had an empty value, so indented lines belong to it
  for (const l of lines.slice(0, end)) {
    if (l.trim() === "" || l.trimStart().startsWith("#")) continue;
    if (/^[ \t]/.test(l)) { if (nestable) continue; return { ok: false, reason: "머리말에 들여쓴 줄이 있습니다(YAML 오류)" }; }
    const m = /^([A-Za-z0-9_-]+):(?:[ \t]+(.*))?$/.exec(l);
    if (!m) return { ok: false, reason: "머리말은 `키: 값` 줄이어야 합니다" };
    if (seen.has(m[1]!)) return { ok: false, reason: `머리말에 ${m[1]} 키가 두 번 있습니다` };
    seen.add(m[1]!);
    let v = (m[2] ?? "").trim();
    nestable = v === "";
    if (m[1] !== "name" && m[1] !== "description") continue;
    if (v === "" || v[0] === "|" || v[0] === ">") return { ok: false, reason: "name·description은 한 줄로 쓰세요" };
    if (v[0] === '"') { if (!/^"[^"\\]*"$/.test(v)) return { ok: false, reason: YAML_HINT }; v = v.slice(1, -1); }
    else if (v[0] === "'") { if (!/^'(?:[^']|'')*'$/.test(v)) return { ok: false, reason: YAML_HINT }; v = v.slice(1, -1).split("''").join("'"); }
    else if (/^[@`*&!%{}[\],?|>#'"]/.test(v) || /^-(\s|$)/.test(v) || v.includes(": ") || v.endsWith(":") || v.includes(" #")) return { ok: false, reason: YAML_HINT };
    kv[m[1]!] = v;
  }
  const { name, description } = kv;
  if (!name) return { ok: false, reason: "SKILL.md 머리말에 name이 없습니다" };
  if (!NAME_RE.test(name) || name.length > 64) return { ok: false, reason: "name은 소문자·숫자·하이픈(연속·양끝 하이픈 불가, 64자 이하)이어야 합니다" };
  if (!description) return { ok: false, reason: "SKILL.md 머리말에 description이 없습니다" };
  if (description.length > 1024) return { ok: false, reason: "description은 1024자 이하여야 합니다" };
  return { ok: true, name, description };
}

// Throws 400 (Korean reason naming the file); returns the decoded files.
export function checkSkillFiles(name: string, files: SkillFile[]): { path: string; data: Buffer }[] {
  if (files.length < 1 || files.length > MAX_FILES) throw bad(`파일은 1~${MAX_FILES}개여야 합니다`);
  const out: { path: string; data: Buffer }[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const f of files) {
    const p = f.path;
    if (typeof p !== "string" || p.length < 1 || p.length > 200 || p.includes("\\") || p.includes(":") || p.startsWith("/")) throw bad(`경로가 올바르지 않습니다: ${String(p).slice(0, 80)}`);
    const segs = p.split("/");
    if (segs.length > 6) throw bad(`경로가 너무 깊습니다(6단계까지): ${p}`);
    for (const s of segs) if (!SEG_RE.test(s) || s === "." || s === ".." || s.endsWith(".") || DEVICE_RE.test(s)) throw bad(`경로에 쓸 수 없는 이름이 있습니다: ${p}`);
    if (typeof f.content !== "string" || f.content.length % 4 !== 0 || !B64_RE.test(f.content)) throw bad(`base64가 올바르지 않습니다: ${p}`);
    const size = (f.content.length / 4) * 3 - (f.content.endsWith("==") ? 2 : f.content.endsWith("=") ? 1 : 0);
    if (size > MAX_FILE) throw bad(`파일이 1MiB를 넘습니다: ${p}`);
    total += size;
    if (total > MAX_TOTAL) throw bad("합계가 2MiB를 넘습니다");
    const lc = p.toLowerCase();
    if (seen.has(lc)) throw bad(`경로가 중복됩니다(대소문자 구분 없음): ${p}`);
    seen.add(lc);
    out.push({ path: p, data: Buffer.from(f.content, "base64") });
  }
  const lcs = [...seen];
  for (const a of lcs) if (lcs.some((b) => b.startsWith(`${a}/`))) throw bad(`파일과 폴더 이름이 겹칩니다: ${a}`);
  const skillMd = out.find((f) => f.path === "SKILL.md");
  if (!skillMd) throw bad("루트에 SKILL.md 파일이 하나 있어야 합니다");
  const sm = parseSkillMd(skillMd.data.toString("utf8"));
  if (!sm.ok) throw bad(`SKILL.md: ${sm.reason}`);
  if (sm.name !== name) throw bad(`SKILL.md의 name("${sm.name}")이 스킬 이름("${name}")과 다릅니다`);
  return out;
}

type Walk = { files: { path: string; bytes: number; mtime: number }[]; error?: string };
// lstat walk: a symlink or non-regular entry makes the folder unusable.
async function walk(root: string, rel = "", acc: Walk = { files: [] }): Promise<Walk> {
  for (const e of await readdir(join(root, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (acc.files.length > 5000) { acc.error ??= "파일이 너무 많습니다"; return acc; }
    if (e.isDirectory()) await walk(root, r, acc);
    else if (e.isFile()) { const s = await lstat(join(root, r)); acc.files.push({ path: r, bytes: s.size, mtime: s.mtimeMs }); }
    else acc.error ??= `일반 파일이 아닌 항목이 있습니다: ${r}`;
  }
  return acc;
}

const exists = (f: string) => lstat(f).then(() => true, (e) => { if (e?.code !== "ENOENT") throw e; return false; });

const okName = (n: unknown): n is string => typeof n === "string" && n.length <= 64 && NAME_RE.test(n);
export const validNames = (v: unknown): string[] => (Array.isArray(v) ? v.filter(okName) : []); // profile.json is read raw: nothing else may reach rm/cp

// Copies library skills into <dir>/agent/skills; returns the names it newly created (not in prev).
// Each copy goes to a dot folder (Pi skips those) and is renamed into place; on failure the new names are removed again, so a re-save succeeds.
// shortcut: remove + rename is not atomic, so a Pi process starting in that instant may miss a skill; an upload of the same skill racing this copy can fail it (retry). Admin-only, rare.
export async function syncProfileSkills(dir: string, p: Paths, next: string[], prev: string[]): Promise<string[]> {
  for (const n of [...next, ...prev]) if (!okName(n)) throw bad(`invalid skill name "${String(n).slice(0, 80)}"`, 400);
  const base = join(dir, "agent", "skills");
  const l = await lstat(base).catch((e) => { if (e?.code !== "ENOENT") throw e; return null; });
  if (l && (l.isSymbolicLink() || !l.isDirectory())) throw bad("agent/skills is not a regular folder; fix it on NFS", 422);
  for (const n of next) {
    if (!prev.includes(n) && (await exists(join(base, n)))) throw bad(`agent/skills/${n} already exists and is not from the library`, 409);
    const w = await walk(join(p.skillLibrary, n));
    if (w.error) throw bad(`${n}: ${w.error}`, 422);
  }
  await mkdir(base, { recursive: true });
  for (const n of prev) if (!next.includes(n)) await rm(join(base, n), { recursive: true, force: true });
  const created: string[] = [];
  const tmp = join(base, `.tmp-${randomUUID()}`);
  try {
    for (const n of next) {
      await rm(tmp, { recursive: true, force: true });
      await cp(join(p.skillLibrary, n), tmp, { recursive: true });
      await rm(join(base, n), { recursive: true, force: true });
      if (!prev.includes(n)) created.push(n);
      await rename(tmp, join(base, n));
    }
  } catch (e) {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
    await undoSkills(dir, created);
    throw e;
  } finally { await rm(tmp, { recursive: true, force: true }).catch(() => {}); }
  return created;
}
// Removes names this call created (never one that was already in profile.json).
export const undoSkills = async (dir: string, created: string[]) => { for (const n of created) if (okName(n)) await rm(join(dir, "agent", "skills", n), { recursive: true, force: true }).catch(() => {}); };

// Folders in agent/skills that the library did not put there.
export async function localSkills(dir: string, skills: string[]): Promise<string[]> {
  try { return (await readdir(join(dir, "agent", "skills"), { withFileTypes: true })).filter((e) => e.isDirectory() && !skills.includes(e.name)).map((e) => e.name).sort(); } catch { return []; }
}

export type PackageSkill = { name: string; description: string; package: string };

// Skills of Pi packages that agent/settings.json lists by absolute local path, for the "/" menu and the admin skills tab. Reads files only, never follows links, never throws.
// `taken` = names the profile owns (its own skills win). Entries: a string, or {source, skills?}.
// shortcut: only absolute local sources (npm:/git:/URL/relative are not listed: they need an install Pi did, not this read);
//   `skills` filters other than [] are ignored (all listed); ignore files (.gitignore) inside a package are not applied; manifest `pi.skills` globs and file entries are skipped (plain folders only);
//   the list can differ from Pi for skills whose front matter parseSkillMd rejects but Pi accepts (folded `description`, missing `name`, .md files directly under skills/); container profiles show none (callers);
//   a bad package is skipped silently. Upgrade by asking Pi (RPC get_commands) if exactness matters.
export async function packageSkills(dir: string, taken: Iterable<string> = []): Promise<PackageSkill[]> {
  const seen = new Set(taken), out: PackageSkill[] = [];
  const settings = await readJson<any>(join(dir, "agent", "settings.json")).catch(() => null);
  const entries: unknown[] = Array.isArray(settings?.packages) ? settings.packages : [];
  const isDir = async (f: string) => (await lstat(f).catch(() => null))?.isDirectory() === true;
  const readSmall = async (f: string) => {
    const s = await lstat(f).catch(() => null);
    return s?.isFile() && s.size <= MAX_MD ? readFile(f, "utf8").catch(() => "") : "";
  };
  // true when every folder from root down to rel is a real folder (no link on the way)
  const plain = async (root: string, rel: string) => { let cur = root; for (const seg of rel.split(/[\\/]/).filter((x) => x && x !== ".")) { cur = join(cur, seg); if (!(await isDir(cur))) return false; } return true; };
  let pkgs = 0;
  for (const x of entries as any[]) {
    const src = typeof x === "string" ? x : typeof x?.source === "string" ? x.source : "";
    if (!src || /^(\\\\|\/\/)/.test(src) || !(isAbsolute(src) || /^[A-Za-z]:[\\/]/.test(src)) || !(await isDir(src))) continue; // UNC paths: never touch network shares
    if (++pkgs > MAX_PKGS) break;
    const obj = typeof x === "object";
    if (obj && ((Array.isArray(x.skills) && x.skills.length === 0) || (x.autoload === false && !(Array.isArray(x.skills) && x.skills.length)))) continue;
    let manifest: any = null;
    try { manifest = JSON.parse(await readSmall(join(src, "package.json"))); } catch { /* no manifest: conventional folder */ }
    // Like Pi: a string entry whose manifest lists any resource type but not skills loads no skills (no `skills/` fallback).
    if (!obj && manifest?.pi?.skills === undefined && ["extensions", "skills", "prompts", "themes"].some((k) => manifest?.pi?.[k] !== undefined)) continue;
    const pkgName = typeof manifest?.name === "string" && manifest.name ? manifest.name.slice(0, 100) : basename(src);
    const declared: unknown = manifest?.pi?.skills;
    const roots: string[] = [];
    for (const r of Array.isArray(declared) ? declared : ["skills"]) {
      if (typeof r !== "string" || /[*?[\]{}!+]/.test(r)) continue;
      const rel = relative(src, resolve(src, r));
      if (rel.startsWith("..") || isAbsolute(rel) || !(await plain(src, rel))) continue;
      roots.push(join(src, rel));
    }
    let count = 0;
    // Like Pi: a folder holding SKILL.md is one skill; otherwise its subfolders are searched (dot folders and node_modules skipped).
    const scan = async (d: string, depth: number): Promise<void> => {
      if (count >= MAX_PKG_SKILLS) return;
      const md = await readSmall(join(d, "SKILL.md"));
      if (md) {
        const sm = parseSkillMd(md);
        if (sm.ok && !seen.has(sm.name)) { seen.add(sm.name); count++; out.push({ name: sm.name, description: sm.description.slice(0, 200), package: pkgName }); }
        return;
      }
      if (depth >= MAX_DEPTH) return;
      const subs = await readdir(d, { withFileTypes: true }).catch(() => []);
      for (const e of subs.sort((a, b) => (a.name < b.name ? -1 : 1))) if (e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules") await scan(join(d, e.name), depth + 1);
    };
    for (const r of roots) await scan(r, 0);
  }
  return out;
}

// Writes the files to a dot folder and renames it into place (replacing `final` when had), so a reader never sees a half-written skill.
async function installSkill(lib: string, name: string, files: { path: string; data: Buffer }[], had: boolean): Promise<void> {
  const final = join(lib, name), id = `${Date.now()}-${randomUUID()}`, inc = join(lib, `.incoming-${id}`), old = join(lib, `.old-${id}`);
  try {
    for (const f of files) { const t = join(inc, f.path); await mkdir(dirname(t), { recursive: true }); await writeFile(t, f.data); }
    if (had) await rename(final, old);
    try { await rename(inc, final); } catch (e) { if (had) await rename(old, final).catch(() => {}); throw e; }
  } catch (e) { await rm(inc, { recursive: true, force: true }).catch(() => {}); throw e; }
  await rm(old, { recursive: true, force: true }).catch(() => {});
}

// Reads a source folder without following links; anything but plain files and folders (or too many or too big files) throws.
async function readSkillDir(root: string, rel = "", acc: SkillFile[] = []): Promise<SkillFile[]> {
  for (const e of await readdir(join(root, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) await readSkillDir(root, r, acc);
    else if (!e.isFile()) throw new Error(`일반 파일이 아닌 항목이 있습니다: ${r}`);
    else {
      if (acc.length >= MAX_FILES || (await lstat(join(root, r))).size > MAX_FILE) throw new Error(`파일이 너무 많거나 1MiB를 넘습니다: ${r}`);
      acc.push({ path: r, content: (await readFile(join(root, r))).toString("base64") });
    }
  }
  return acc;
}

// Adds each folder of `src` to the library unless the library already has that name (never overwrites). Returns how many were added.
// A bad skill is skipped with one warning. Two gateways may run this at once: the loser's rename fails because the folder now exists, and it skips quietly.
export async function seedDefaultSkills(p: Paths, src: string, warn: (m: string) => void = console.error): Promise<number> {
  const lib = p.skillLibrary;
  const entries = await readdir(src, { withFileTypes: true }).catch((e) => { if (e?.code !== "ENOENT") throw e; return []; });
  let added = 0;
  for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (e.name.startsWith(".")) continue;
    if (e.isSymbolicLink()) { warn(`default skill "${e.name}" skipped: 링크는 따라가지 않습니다`); continue; }
    if (!e.isDirectory()) continue;
    try {
      if (!NAME_RE.test(e.name) || e.name.length > 64) throw new Error("폴더 이름이 스킬 이름 규칙에 맞지 않습니다");
      if (await exists(join(lib, e.name))) continue;
      const files = checkSkillFiles(e.name, await readSkillDir(join(src, e.name)));
      await mkdir(lib, { recursive: true });
      const have = (await readdir(lib, { withFileTypes: true })).filter((x) => !x.name.startsWith(".") && x.isDirectory()).length;
      if (have >= MAX_SKILLS) { warn(`default skill "${e.name}" skipped: 보관함이 가득 찼습니다(${MAX_SKILLS}개)`); continue; }
      try { await installSkill(lib, e.name, files, false); added++; } catch (err) { if (!(await exists(join(lib, e.name)))) throw err; }
    } catch (err) { warn(`default skill "${e.name}" skipped: ${(err as Error).message}`); }
  }
  return added;
}

export function registerSkills(v1: FastifyInstance, p: Paths, h: AdminHelpers): void {
  const { opts, fail, dirOf, gate } = h;
  const lib = p.skillLibrary;
  const checkName = (req: any, name: string) => { if (!NAME_RE.test(name) || name.length > 64) throw fail(400, "invalid skill name"); req.audit = { target: name }; };
  const names = async () => (await readdir(lib, { withFileTypes: true }).catch((e) => { if (e?.code !== "ENOENT") throw e; return []; })).filter((e) => !e.name.startsWith(".") && e.isDirectory()).map((e) => e.name).sort();

  // Reads a library folder; valid=false for a hand-placed folder that fails the rules.
  const inspect = async (name: string) => {
    const root = join(lib, name);
    const w = await walk(root).catch((e): Walk => ({ files: [], error: `읽을 수 없습니다: ${e?.code ?? "error"}` }));
    let description = "", error = w.error;
    if (!error) {
      const sm = await readFile(join(root, "SKILL.md"), "utf8").then(parseSkillMd, () => ({ ok: false as const, reason: "SKILL.md가 없습니다" }));
      if (!sm.ok) error = sm.reason; else if (sm.name !== name) error = `SKILL.md의 name("${sm.name}")이 폴더 이름과 다릅니다`; else description = sm.description;
    }
    return { name, description, files: w.files, bytes: w.files.reduce((a, f) => a + f.bytes, 0), updatedAt: new Date(Math.max(0, ...w.files.map((f) => f.mtime))).toISOString(), valid: !error, ...(error ? { error } : {}) };
  };

  const clean = async () => {
    for (const e of await readdir(lib).catch(() => [] as string[])) {
      const m = /^\.(?:incoming|old)-(\d+)-/.exec(e); // age by the name: a renamed folder keeps its old mtime
      if (m && Date.now() - Number(m[1]) > 3_600_000) await rm(join(lib, e), { recursive: true, force: true }).catch(() => {});
    }
  };

  v1.get("/admin/skills", opts(), async () => {
    const used = (await profilesUsing(p, "skills")).uses;
    return Promise.all((await names()).map(async (n) => { const { files, ...r } = await inspect(n); return { ...r, files: files.length, usedBy: used.filter((u) => u.values.includes(n)).map((u) => u.profile) }; }));
  });

  v1.get<{ Params: { name: string } }>("/admin/skills/:name", opts(), async (req) => {
    checkName(req, req.params.name);
    if (!(await names()).includes(req.params.name)) throw fail(404, "skill not found");
    const r = await inspect(req.params.name);
    const skillMd = (await readFile(join(lib, req.params.name, "SKILL.md")).catch(() => Buffer.alloc(0))).subarray(0, 100_000).toString("utf8");
    return { name: r.name, description: r.description, files: r.files.map(({ path, bytes }) => ({ path, bytes })), skillMd };
  });

  v1.put<{ Params: { name: string }; Body: { files: SkillFile[] } }>("/admin/skills/:name", {
    ...opts({ body: { type: "object", additionalProperties: false, required: ["files"], properties: { files: { type: "array", maxItems: MAX_FILES, items: { type: "object", additionalProperties: false, required: ["path", "content"], properties: { path: { type: "string" }, content: { type: "string" } } } } } } }),
    bodyLimit: 4_194_304, // 2 MiB of files is ~2.8 MB as base64 JSON (global limit is 1.1 MB)
  }, async (req) => {
    const name = req.params.name;
    checkName(req, name);
    const files = checkSkillFiles(name, req.body.files);
    await mkdir(lib, { recursive: true });
    await clean();
    const final = join(lib, name), had = await exists(final);
    if (!had && (await names()).length >= MAX_SKILLS) throw fail(409, `at most ${MAX_SKILLS} skills in the library`);
    await installSkill(lib, name, files, had);
    const users = (await profilesUsing(p, "skills")).uses.filter((u) => u.values.includes(name));
    const r = await fanOut(users.map((u) => u.profile), async (profile) => {
      await syncProfileSkills(p.profileDir(profile), p, [name], [name]); // only the uploaded skill
    });
    return { ok: true, created: !had, ...r };
  });

  v1.delete<{ Params: { name: string } }>("/admin/skills/:name", opts(), async (req, reply) => {
    checkName(req, req.params.name);
    if (!(await names()).includes(req.params.name)) throw fail(404, "skill not found");
    const { uses, skipped } = await profilesUsing(p, "skills");
    if (skipped.length) return reply.code(409).send({ error: "profile.json unreadable in some profiles; fix them first", usedBy: [], skipped });
    const usedBy = uses.filter((u) => u.values.includes(req.params.name)).map((u) => u.profile);
    if (usedBy.length) return reply.code(409).send({ error: "skill in use", usedBy });
    await rm(join(lib, req.params.name), { recursive: true, force: true });
    return reply.code(204).send();
  });

  v1.put<{ Params: { name: string }; Body: { skills: string[] } }>("/admin/profiles/:name/skills", opts({
    body: { type: "object", additionalProperties: false, required: ["skills"], properties: { skills: { type: "array", maxItems: 50, uniqueItems: true, items: { type: "string", maxLength: 64 } } } },
  }), async (req) => {
    assertName("profile", req.params.name);
    req.audit = { target: req.params.name };
    const dir = await dirOf(req.params.name);
    const pjFile = join(dir, "profile.json");
    const readPj = async () => {
      const pj = await readJson<any>(pjFile).catch((e) => { if (!(e instanceof SyntaxError)) throw e; return null; });
      if (!pj || typeof pj !== "object" || Array.isArray(pj)) throw fail(422, "profile.json is not valid; fix it first");
      return pj;
    };
    const pj = await readPj();
    const next = req.body.skills;
    if (next.length) gate(pj);
    const have = await names();
    for (const n of next) if (!NAME_RE.test(n) || !have.includes(n) || !(await inspect(n)).valid) throw fail(400, `unknown skill "${n}"`);
    const prev = validNames(pj.skills);
    const created = await syncProfileSkills(dir, p, next, prev);
    // The slow copy above ran outside the lock, from `prev`. profile.json is read again inside it: a save made meanwhile is kept, and this one backs out.
    try {
      await profileLock(dir, async () => {
        const { skills: now, ...rest } = await readPj();
        if (JSON.stringify(validNames(now)) !== JSON.stringify(prev)) throw fail(409, "profile skills changed meanwhile; save again");
        await writeJson(pjFile, next.length ? { ...rest, skills: next } : rest);
      });
    } catch (e) { await undoSkills(dir, created); throw e; }
    return { ok: true };
  });
}
