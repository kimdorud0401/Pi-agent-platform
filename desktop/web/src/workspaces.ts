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
  return key(p).startsWith(pre) ? p.slice(pre.length).split(/[\\/]/).join(sep) : null;
}
