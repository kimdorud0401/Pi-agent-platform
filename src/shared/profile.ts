import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { readJson } from "./json-file.ts";
import { assertName } from "./names.ts";
import { paths } from "./paths.ts";

export class ProfileError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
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
  agentDir: string;
};

const DEFAULT_TOOLS = ["read", "grep", "find", "ls"];
const TOOL_NAME_RE = /^[a-z][a-z0-9_-]*$/;

const fail = (reason: string): never => {
  throw new ProfileError(422, reason);
};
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
  if (isolation === "container") return fail('isolation "container" is not supported yet');

  // Pi splits --tools on commas and trims: anything that is not a plain tool name could smuggle in another tool.
  const bad = tools.find((t) => !TOOL_NAME_RE.test(t));
  if (bad !== undefined) return fail(`profile "${name}": tool name ${JSON.stringify(bad)} is invalid (lowercase letters, digits, _ and - only)`);
  const allowShell = raw.allowShellWithoutContainer ?? false;
  // Allow-list: every tool beyond the read-only defaults can change or run things.
  if (tools.some((t) => !DEFAULT_TOOLS.includes(t)) && allowShell !== true) {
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

  return {
    name,
    agent: "pi",
    runtimeVersion: raw.runtimeVersion,
    model: raw.model,
    tools: tools as string[],
    isolation: "account",
    allowShellWithoutContainer: allowShell === true,
    attachLotSummary: raw.attachLotSummary ?? true,
    idleTimeoutSec,
    ...(raw.responseSchema !== undefined ? { responseSchema: raw.responseSchema } : {}),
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
