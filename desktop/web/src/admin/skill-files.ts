// Client side of the skill upload: same limits as src/gateway/skills.ts (the server re-checks everything).
export const MAX_FILES = 2000, MAX_TOTAL = 52_428_800, MAX_FILE = 20_971_520;
const DEVICE_RE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/, SEG_RE = /^[A-Za-z0-9._-]{1,100}$/;

export function b64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); // chunks: no spread of a 1 MiB array
  return btoa(s);
}

// relPath is webkitRelativePath (folder/…) or a bare file name. The common top folder is the skill name; without one, `name` must be given.
export function toSkillPayload(files: { relPath: string; bytes: Uint8Array }[], name?: string): { name: string; files: { path: string; content: string }[] } | { error: string } {
  if (!files.length) return { error: "파일을 선택하세요" };
  const parts = files.map((f) => ({ segs: f.relPath.split("\\").join("/").split("/").filter(Boolean), bytes: f.bytes }));
  const top = parts[0]!.segs[0];
  const common = parts.every((p) => p.segs.length > 1 && p.segs[0] === top);
  const skill = common ? top! : (name ?? "").trim();
  if (!NAME_RE.test(skill) || skill.length > 64) return { error: common ? `폴더 이름 "${skill}"을(를) 스킬 이름으로 쓸 수 없습니다(소문자·숫자·하이픈)` : "스킬 이름을 소문자·숫자·하이픈으로 입력하세요" };
  if (files.length > MAX_FILES) return { error: `파일은 ${MAX_FILES}개까지입니다` };
  let total = 0;
  const out: { path: string; content: string }[] = [];
  const lc = new Set<string>();
  for (const p of parts) {
    const segs = common ? p.segs.slice(1) : p.segs;
    const path = segs.join("/");
    if (!segs.length || path.length > 200 || segs.some((s) => !SEG_RE.test(s) || s === "." || s === ".." || s.endsWith(".") || DEVICE_RE.test(s))) return { error: `쓸 수 없는 경로입니다: ${path}` };
    if (lc.has(path.toLowerCase())) return { error: `경로가 중복됩니다(대소문자 구분 없음): ${path}` };
    lc.add(path.toLowerCase());
    if (p.bytes.length > MAX_FILE) return { error: `파일이 20MiB를 넘습니다: ${path}` };
    total += p.bytes.length;
    if (total > MAX_TOTAL) return { error: "합계가 50MiB를 넘습니다" };
    out.push({ path, content: b64(p.bytes) });
  }
  const paths = [...lc];
  for (const a of paths) if (paths.some((b) => b.startsWith(`${a}/`))) return { error: `파일과 폴더 이름이 겹칩니다: ${a}` };
  if (!out.some((f) => f.path === "SKILL.md")) return { error: "폴더 바로 아래에 SKILL.md가 있어야 합니다" };
  return { name: skill, files: out };
}
