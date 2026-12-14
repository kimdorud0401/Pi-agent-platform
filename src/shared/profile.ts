import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { readJson } from "./json-file.ts";
import { assertName } from "./names.ts";
import { type ExtraPath, extraPathsShape } from "./extra-paths.ts";
import { extNameOk } from "./extension-library.ts";
import { envShape, pathDirsShape } from "./profile-env.ts";
import { paths } from "./paths.ts";
import { isSubRef } from "./subscription.ts";

export class ProfileError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export const PI15 = "이 기능은 Pi 1.5 이상 프로파일에서만 쓸 수 있습니다";

// Leading "major.minor" of runtimeVersion; a string without it (custom folder name) counts as supported. "1" is 1.0.
export function runtimeAtLeast15(version: unknown): boolean {
  if (typeof version !== "string" || version === "") return false;
  const m = /^(\d+)(?:\.(\d+))?/.exec(version);
  if (!m) return true;
  const major = Number(m[1]);
  return major > 1 || (major === 1 && Number(m[2] ?? 0) >= 5);
}

export type Profile = {
  name: string;
  agent: "pi";
  runtimeVersion: string;
  model: string;
  tools: string[];
  isolation: "account" | "container";
  allowShellWithoutContainer: boolean;
  attachLotSummary: boolean;
  idleTimeoutSec: number;
  responseSchema?: object;
  piContextFiles: boolean;
  piMcp: boolean;
  piExtensions: boolean;
  mcpTools: string[];
  extraPaths: ExtraPath[];
  allowSessionPaths: boolean;
  sessionWorkspace: boolean;
  codePullRequests: boolean;
  codeRepos: string[]; // names from the server's CODE_REPOS_FILE or the code repository registry (code-repos.json)
  scripts: string[]; // script bundle names: folders directly under the agent server's SCRIPT_ROOT
  extensions: string[]; // extension library names; the agent server passes each with -e (Pi 1.5+, set on their own screen)
  skills: string[]; // skill library names; the agent server passes each folder with --skill (Pi 1.5+, set on their own screen)
  free: boolean; // no path guard and every tool; a session starts only where the agent server has ALLOW_FREE_PROFILES=1
  confirmCards: boolean; // the agent may ask the user with a question or approval card (absent in the file: on)
  orchestrate: boolean; // free profiles only (false otherwise, whatever the file says): a parentless session gets the delegate tool where the agent server has ALLOW_ORCHESTRATION=1
  subscriptionRefs: string[]; // "<provider>/<model>" of subscription providers; the only mark of a subscription model
  env: Record<string, string>; // plain profile environment variables (profile-env.ts); secret ones never come from this file
  pathDirs: string[]; // run paths, first on PATH in this order; the agent server checks them against RUN_PATH_ROOTS at every start
  agentDir: string;
};

const DEFAULT_TOOLS = ["read", "grep", "find", "ls"];
const TOOL_NAME_RE = /^[a-z][a-z0-9_-]*$/;
const MCP_TOOL_RE = /^(codemode|tool_search|mcp__[A-Za-z0-9_]{1,64}__\*)$/;

const fail = (reason: string): never => {
  throw new ProfileError(422, reason);
};
const NAME_OK = (n: string) => { try { assertName("repository", n); return true; } catch { return false; } };
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.length > 0;

export async function loadProfile(p: ReturnType<typeof paths>, name: string): Promise<Profile> {
  assertName("profile", name);
  const dir = p.profileDir(name);

  let raw: any;
  try {
    raw = await readJson<any>(join(dir, "profile.json"));
  } catch (e) {
    // Only bad JSON is the profile author's fault; other read errors (EACCES, EIO, ...) are server errors.
    if (e instanceof SyntaxError) return fail(`profile "${name}": profile.json is not valid JSON`);
    throw e;
  }
  // readJson returns null for a missing file; a file containing just `null` is treated the same way.
  if (raw === null) throw new ProfileError(404, `profile "${name}" not found`);
  return validateProfile(name, raw, dir);
}

export function validateProfile(name: string, raw: any, dir: string): Profile {
  if (typeof raw !== "object" || Array.isArray(raw)) return fail(`profile "${name}": profile.json must be an object`);

  if (raw.agent !== "pi") return fail(`profile "${name}": agent must be "pi"`);
  if (!nonEmpty(raw.runtimeVersion)) return fail(`profile "${name}": runtimeVersion must be a non-empty string`);
  if (!nonEmpty(raw.model)) return fail(`profile "${name}": model must be a non-empty string`);

  const tools: unknown = raw.tools ?? DEFAULT_TOOLS;
  if (!Array.isArray(tools) || !tools.every(nonEmpty)) {
    return fail(`profile "${name}": tools must be an array of non-empty strings`);
  }
  const isolation = raw.isolation ?? "account";
  if (isolation !== "account" && isolation !== "container") {
    return fail(`profile "${name}": isolation must be "account" or "container"`);
  }

  // Pi splits --tools on commas and trims: anything that is not a plain tool name could smuggle in another tool.
  const bad = tools.find((t) => !TOOL_NAME_RE.test(t));
  if (bad !== undefined) return fail(`profile "${name}": tool name ${JSON.stringify(bad)} is invalid (lowercase letters, digits, _ and - only)`);
  const allowShell = raw.allowShellWithoutContainer ?? false;
  if (raw.free !== undefined && typeof raw.free !== "boolean") return fail(`profile "${name}": free must be a boolean`);
  if (raw.free === true && isolation === "container") return fail(`profile "${name}": free cannot be used with isolation "container"`);
  if (raw.orchestrate !== undefined && typeof raw.orchestrate !== "boolean") return fail(`profile "${name}": orchestrate must be a boolean`);
  if (raw.confirmCards !== undefined && typeof raw.confirmCards !== "boolean") return fail(`profile "${name}": confirmCards must be a boolean`);
  // Allow-list: every tool beyond the read-only defaults can change or run things. A free profile's tools are not used.
  if (raw.free !== true && isolation === "account" && tools.some((t) => !DEFAULT_TOOLS.includes(t)) && allowShell !== true) {
    return fail(`profile "${name}": tools other than read, grep, find and ls need allowShellWithoutContainer: true`);
  }
  if (raw.attachLotSummary !== undefined && typeof raw.attachLotSummary !== "boolean") {
    return fail(`profile "${name}": attachLotSummary must be a boolean`);
  }

  const idleTimeoutSec = raw.idleTimeoutSec ?? 600;
  if (typeof idleTimeoutSec !== "number" || !(idleTimeoutSec > 0)) {
    return fail(`profile "${name}": idleTimeoutSec must be a positive number`);
  }
  if (raw.responseSchema !== undefined && (typeof raw.responseSchema !== "object" || raw.responseSchema === null || Array.isArray(raw.responseSchema))) {
    return fail(`profile "${name}": responseSchema must be an object`);
  }

  for (const k of ["piContextFiles", "piMcp", "piExtensions", "piMcpLocal"]) {
    if (raw[k] !== undefined && typeof raw[k] !== "boolean") return fail(`profile "${name}": ${k} must be a boolean`);
  }
  const mcpTools: unknown = raw.mcpTools ?? [];
  if (!Array.isArray(mcpTools) || mcpTools.length > 64 || !mcpTools.every((t) => typeof t === "string" && MCP_TOOL_RE.test(t))) {
    return fail(`profile "${name}": mcpTools must be an array (max 64) of codemode, tool_search or mcp__<server>__*`);
  }
  // Registry selections (written by their own screens): shape only. 240 covers "<server, 32>/<model id, 200>".
  if (Array.isArray(raw.skills) && !raw.skills.every((x: unknown) => typeof x === "string" && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(x) && x.length <= 64)) return fail(`profile "${name}": skills must be library skill names (lowercase letters, digits, hyphens)`);
  for (const k of ["modelRefs", "skills", "mcpServers"]) {
    const v = raw[k];
    if (v !== undefined && (!Array.isArray(v) || v.length > 200 || !v.every((x) => nonEmpty(x) && x.length <= 240))) {
      return fail(`profile "${name}": ${k} must be an array of non-empty strings`);
    }
  }
  const subscriptionRefs: unknown = raw.subscriptionRefs ?? [];
  if (!Array.isArray(subscriptionRefs) || subscriptionRefs.length > 200 || !subscriptionRefs.every((x) => typeof x === "string" && isSubRef(x))) {
    return fail(`profile "${name}": subscriptionRefs must be an array of <provider>/<model> for a subscription provider`);
  }
  const extraPaths: unknown = raw.extraPaths ?? [];
  const shapeError = extraPathsShape(extraPaths);
  if (shapeError) return fail(`profile "${name}": extraPaths ${shapeError}`);
  if (raw.allowSessionPaths !== undefined && typeof raw.allowSessionPaths !== "boolean") return fail(`profile "${name}": allowSessionPaths must be a boolean`);
  if (raw.sessionWorkspace !== undefined && typeof raw.sessionWorkspace !== "boolean") return fail(`profile "${name}": sessionWorkspace must be a boolean`);
  if (raw.codePullRequests !== undefined && typeof raw.codePullRequests !== "boolean") return fail(`profile "${name}": codePullRequests must be a boolean`);
  const codeRepos: unknown = raw.codeRepos ?? [];
  if (!Array.isArray(codeRepos) || codeRepos.length > 20 || new Set(codeRepos).size !== codeRepos.length || !codeRepos.every((n) => typeof n === "string" && NAME_OK(n))) {
    return fail(`profile "${name}": codeRepos must be an array (max 20, no duplicates) of repository names`);
  }
  const extensions: unknown = raw.extensions ?? [];
  if (!Array.isArray(extensions) || extensions.length > 50 || new Set(extensions).size !== extensions.length || !extensions.every(extNameOk)) {
    return fail(`profile "${name}": extensions must be an array (max 50, no duplicates) of extension library names`);
  }
  const scripts: unknown = raw.scripts ?? [];
  if (!Array.isArray(scripts) || scripts.length > 20 || new Set(scripts).size !== scripts.length || !scripts.every((n) => typeof n === "string" && NAME_OK(n))) {
    return fail(`profile "${name}": scripts must be an array (max 20, no duplicates) of script bundle names`);
  }
  const env: unknown = raw.env ?? {};
  const envError = envShape(env);
  if (envError) return fail(`profile "${name}": env ${envError}`);
  const pathDirs: unknown = raw.pathDirs ?? [];
  const dirsError = pathDirsShape(pathDirs);
  if (dirsError) return fail(`profile "${name}": pathDirs ${dirsError}`);

  return {
    name,
    agent: "pi",
    runtimeVersion: raw.runtimeVersion,
    model: raw.model,
    tools: tools as string[],
    isolation,
    allowShellWithoutContainer: allowShell === true,
    attachLotSummary: raw.attachLotSummary ?? true,
    idleTimeoutSec,
    ...(raw.responseSchema !== undefined ? { responseSchema: raw.responseSchema } : {}),
    piContextFiles: raw.piContextFiles ?? true,
    piMcp: raw.piMcp ?? true,
    piExtensions: raw.piExtensions ?? true,
    mcpTools: mcpTools as string[],
    extraPaths: extraPaths as ExtraPath[],
    allowSessionPaths: raw.allowSessionPaths ?? false,
    sessionWorkspace: raw.sessionWorkspace ?? false,
    codePullRequests: raw.codePullRequests ?? false,
    codeRepos: codeRepos as string[],
    scripts: scripts as string[],
    extensions: extensions as string[],
    skills: (raw.skills ?? []) as string[],
    free: raw.free === true,
    confirmCards: raw.confirmCards ?? true,
    orchestrate: raw.orchestrate === true && raw.free === true, // a profile that is not free keeps it in the file, off
    subscriptionRefs: subscriptionRefs as string[],
    env: { ...(env as Record<string, string>) },
    pathDirs: pathDirs as string[],
    agentDir: join(dir, "agent"),
  };
}

// Lists folders that contain profile.json. Does not validate them.
export async function listProfiles(p: ReturnType<typeof paths>): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(p.profilesRoot, { withFileTypes: true });
  } catch (e: any) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
  const found = await Promise.all(
    entries.filter((e) => e.isDirectory()).map(async (e) => {
      try {
        return (await stat(join(p.profilesRoot, e.name, "profile.json"))).isFile() ? e.name : null;
      } catch {
        return null;
      }
    }),
  );
  return found.filter((n): n is string => n !== null).sort();
}
