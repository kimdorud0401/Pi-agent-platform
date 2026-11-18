// Same rule as runtimeAtLeast15 on the server: leading "major.minor"; a name without digits (custom folder) counts as supported; "1" is 1.0.
export const PI15 = "이 기능은 Pi 1.5 이상 프로파일에서만 쓸 수 있습니다";
export function atLeast15(v: string): boolean {
  if (typeof v !== "string" || v === "") return false;
  const m = /^(\d+)(?:\.(\d+))?/.exec(v);
  if (!m) return true;
  const major = Number(m[1]);
  return major > 1 || (major === 1 && Number(m[2] ?? 0) >= 5);
}
