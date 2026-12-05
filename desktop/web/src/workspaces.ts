import { joinUnder } from "./extra-paths.ts";

// An empty sub path sends the root as given: joinUnder would turn "D:\\" into "D:" and "/" into "".
export const workspacePath = (root: string, sub: string): string | null => (sub.trim() ? joinUnder(root, sub.trim()) : root);

// The part of `picked` under `root` ("" when it is root itself), written with root's separator; null when `picked` is outside root.
// A root that looks like a Windows path (drive letter or backslash) is compared without case.
export function subPathUnder(root: string, picked: string): string | null {
  const win = /^[A-Za-z]:|\\/.test(root);
  const strip = (p: string) => p.replace(/[\\/]+$/, "");
  const key = (p: string) => (win ? p.replace(/\//g, "\\").toLowerCase() : p);
  const r = strip(root), p = strip(picked), sep = root.includes("\\") && !root.includes("/") ? "\\" : "/";
  if (key(p) === key(r)) return "";
  const pre = key(r) + (win ? "\\" : "/");
  if (!key(p).startsWith(pre)) return null;
  // Lower-casing can change the length (İ), so the cut point is found in the original text, not by pre.length.
  let n = 0;
  while (n < p.length && key(p.slice(0, n)) !== pre) n++;
  return n < p.length ? p.slice(n).split(/[\\/]/).join(sep) : null;
}
