import { readdirSync } from "node:fs";
import path from "node:path";
import { inside, resolveReal } from "./extra-paths.ts";
import { paths } from "./paths.ts";

// Start check for LOT_WIKI_ROOT and LIBRARY_WIKI_ROOT (paths.ts). Throws on a value no service may run with; returns warnings to log.
// Every session reads the whole lot root and the structurer writes below both, so neither may touch a private folder
// (`priv`: the caller's run folder, plus <nfs>/agent), LOG_ROOT, or the other one.
export function checkWikiRoots(nfsRoot: string, logRoot: string, priv: string[] = [], env: NodeJS.ProcessEnv = process.env): string[] {
  const p = paths(nfsRoot, logRoot);
  const set = ([["LOT_WIKI_ROOT", p.lotsRoot, p.lotsDefault], ["LIBRARY_WIKI_ROOT", p.libraryRoot, p.libraryDefault]] as const).filter(([name, dir, dflt]) => env[name]?.trim() && dir !== dflt); // naming the default place changes nothing
  const overlap = (a: string, b: string) => inside(a, b) || inside(b, a);
  const warnings: string[] = [];
  for (const [name, dir, dflt] of set) {
    const raw = env[name]!.trim();
    if (!path.isAbsolute(raw)) throw new Error(`${name} must be an absolute path`);
    const real = resolveReal(dir);
    // The root goes into the guard's separator-joined lists and, line by line, into the system prompt.
    if (real.includes(path.delimiter) || /[\x00-\x1f\x7f]/.test(real)) throw new Error(`${name} resolves to a path containing the path list separator or a control character`);
    for (const [what, other] of [["NFS_ROOT/agent", path.join(nfsRoot, "agent")], ["LOG_ROOT", logRoot], ...priv.map((d) => ["a run folder", d])] as [string, string][])
      if (overlap(real, resolveReal(other))) throw new Error(`${name} must not be, contain or lie inside ${what}`);
    // Inside the program folder is fine (a single node keeps its data there); holding it would let sessions read and the structurer write the program.
    if (inside(resolveReal(path.resolve(import.meta.dirname, "../..")), real)) throw new Error(`${name} must not be or contain the program folder`);
    // Nothing is moved: with output left at the default place the structurer would start every log from the beginning.
    let left = 0;
    try { left = readdirSync(dflt).length; } catch { /* missing or unreadable: nothing to warn about */ }
    if (left) warnings.push(`${name} is set but the default folder still holds ${left} entries (${dflt}): they are not used; move them into ${dir} or their logs are processed again from the start`);
  }
  if (set.length && overlap(resolveReal(p.lotsRoot), resolveReal(p.libraryRoot))) throw new Error("LOT_WIKI_ROOT and LIBRARY_WIKI_ROOT must not be, contain or lie inside one another");
  return warnings;
}
