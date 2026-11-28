// Pi extension: blocks file-tool calls whose paths fall outside AGENT_ALLOWED_ROOTS (and, when set, writes outside AGENT_WRITE_ROOTS).
// Loaded by Pi itself (pi -e <this file>), so it may import only node: built-ins.
// The shell is only string-checked (AGENT_SHELL_CHECK=1, non-container sessions); a container confines it by mounts instead.
import fs from "node:fs";
import path from "node:path";

const DENY = { block: true, reason: "path outside allowed roots" } as const;
const PATH_TOOLS = new Set(["read", "grep", "find", "ls"]);

const fold = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);

// Resolves symlinks on the deepest existing ancestor and re-appends the missing tail.
const resolveReal = (target: string): string => {
  let current = path.resolve(target);
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...tail.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.join(current, ...tail.reverse());
      tail.push(path.basename(current));
      current = parent;
    }
  }
};

export function isAllowed(target: string, cwd: string, roots: string[]): boolean {
  const resolved = fold(resolveReal(path.resolve(cwd, target)));
  return roots.some((root) => {
    const rel = path.relative(fold(resolveReal(root)), resolved);
    return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
  });
}

// Pi rewrites these before use (~, @, file:, unicode spaces, MSYS drive paths); reject instead of mirroring.
export function isReinterpreted(p: string, platform: string = process.platform): boolean {
  if (/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/.test(p)) return true;
  if (p.startsWith("@") || p.startsWith("~") || /^file:/i.test(p)) return true;
  return platform === "win32" && /^([/\\][a-z]([/\\]|$)|\/(cygdrive|mnt)\/)/i.test(p);
}

const escapesRoot = (glob: string) =>
  path.isAbsolute(glob) || glob.split(/[\\/]/).includes("..");

// A segment made only of . or .. followed by glob parts (*, ?, or a bracket set that can match a dot): it can expand to .. (dash, bash < 5.2).
const DOT_GLOB = /^\.\.?(?:[*?]|\[(?=[^\]]*[.!^\-]|\[:)(?:\[:[a-z]+:\]|[^\]])+\])+$/;

// Best-effort: first fragment of the command that points outside roots, or null. Variables and subshells are not followed; segments that can expand to .. (.*, .?, .[.]) are blocked.
export function shellPathProblem(command: string, cwd: string, roots: string[], platform: string = process.platform): string | null {
  const win = platform === "win32";
  const p = win ? path.win32 : path.posix; // lexical work follows the target platform; only isAllowed touches the real filesystem
  // POSIX shells drop backslash escapes (\/etc); a second pass without quotes catches joins like .""./x.
  // Extra passes only add blocks (inside single quotes a backslash is literal). Known POSIX false positives: sed 's,/old,/new,' f; grep '\.\./' f.
  const texts = win ? [command] : [command, command.replace(/\\/g, "")];
  for (const src of texts.flatMap((t) => [t, t.replace(/["']/g, "")])) {
    // Splitting with and without ,{} (brace lists) means the second set can only add blocks.
    for (const frag of [...src.split(/[\s;|&<>()="'`]+/), ...src.split(/[\s;|&<>()="'`,{}]+/)]) {
      if (frag.startsWith("~")) return frag;
      if (frag.split(win ? /[\\/]/ : "/").some((s) => DOT_GLOB.test(s))) return frag;
      const abs = frag.startsWith("/") || (win && /^([a-z]:[\\/]|\\)/i.test(frag));
      if (!abs && !frag.split(/[\\/]/).includes("..")) continue;
      if (win && isReinterpreted(frag, platform)) return frag;
      const resolved = p.resolve(cwd, frag);
      // A fragment with a .. segment is never exempt (it could climb to look like /usr/...); it must pass isAllowed.
      if (!win && frag.startsWith("/") && !frag.split(/[\\/]/).includes("..") && (["/dev/null", "/dev/stdout", "/dev/stderr"].includes(resolved) || /^\/(usr|bin|sbin|lib|lib64)(\/|$)/.test(resolved))) continue;
      if (!isAllowed(resolved, cwd, roots)) return frag;
    }
  }
  return null;
}

export default function (pi: any): void {
  pi.on("tool_call", async (event: any, ctx?: any) => {
    const input = event.input ?? {};
    // Pi resolves tool paths against ctx.cwd when present.
    const cwd = typeof ctx?.cwd === "string" && ctx.cwd ? ctx.cwd : process.cwd();
    // AGENT_WRITE_ROOTS present (lot wiki runs; an empty list denies every write): every tool outside the read set must name a .md file
    // inside a write root, with no segment below the root starting with "." (keeps out e.g. .pi/ settings). Fail closed otherwise.
    const rawWrite = process.env.AGENT_WRITE_ROOTS;
    if (rawWrite !== undefined && !PATH_TOOLS.has(event.toolName)) {
      const writeRoots = rawWrite.split(path.delimiter).filter(Boolean);
      if (typeof input.path !== "string" || isReinterpreted(input.path)) return DENY;
      const resolved = fold(resolveReal(path.resolve(cwd, input.path)));
      const ok = writeRoots.some((root) => {
        const rel = path.relative(fold(resolveReal(root)), resolved);
        return rel !== "" && !path.isAbsolute(rel) && /\.md$/i.test(rel) && rel.split(/[\\/]/).every((s) => s !== "" && !s.startsWith("."));
      });
      if (!ok) return DENY;
    }
    // MCP tools: a remote server's path argument is not a local path (E7-4: the guard blocked them all).
    // Command (stdio) servers are skipped too: an admin registered them (docs/adr/0002) or wrote them into agent/mcp.json on NFS (run only when piMcpLocal is on).
    if (typeof event.toolName === "string" && event.toolName.startsWith("mcp__")) return undefined;
    const roots = (process.env.AGENT_ALLOWED_ROOTS ?? "").split(path.delimiter).filter(Boolean);
    // Non-container sessions: the shell has no mount confinement, so check the command text (fail closed if the field is missing).
    if (process.env.AGENT_SHELL_CHECK === "1") {
      if (typeof input.command === "string") {
        const frag = shellPathProblem(input.command, cwd, roots);
        if (frag !== null) return { block: true, reason: `path outside allowed roots: ${frag}` };
      } else if (event.toolName === "bash" || event.toolName === "powershell") return DENY;
    }

    // Tools without a path argument pass through; known file tools default to cwd.
    let target: string | undefined;
    if (typeof input.path === "string") target = input.path;
    else if (input.path === undefined && PATH_TOOLS.has(event.toolName)) target = cwd;
    else if (input.path !== undefined) return DENY; // non-string path: fail closed

    if (typeof input.path === "string" && isReinterpreted(input.path)) return DENY;
    // AGENT_FILE_WRITE_ROOTS (chat sessions): path tools outside the read set (write, edit) only inside these, so a lot folder stays the wiki's.
    const rawFileWrite = process.env.AGENT_FILE_WRITE_ROOTS;
    if (rawFileWrite !== undefined && target !== undefined && !PATH_TOOLS.has(event.toolName)) {
      const fw = rawFileWrite.split(path.delimiter).filter(Boolean);
      if (!isAllowed(target, cwd, fw)) return { block: true, reason: `writes only inside ${fw.join(", ") || "(none)"}` };
    }
    if (target !== undefined && !isAllowed(target, cwd, roots)) return DENY;
    // Pi's read retries renamed variants of a missing path (NFD, U+2019, U+202F); a missing target fails anyway.
    if (event.toolName === "read" && target !== undefined && !fs.existsSync(path.resolve(cwd, target))) return DENY;
    const bad = (v: unknown) => v !== undefined && (typeof v !== "string" || escapesRoot(v));
    if (event.toolName === "grep" && bad(input.glob)) return DENY;
    if (event.toolName === "find" && bad(input.pattern)) return DENY;
    return undefined;
  });
}
