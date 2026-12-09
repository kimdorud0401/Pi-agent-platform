import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { extraForbidden, fold, inside, mergeExtraPaths, resolveExtraPaths, resolveReal } from "../shared/extra-paths.ts";
import type { ExtraPath } from "../shared/extra-paths.ts";
import { runtimeAtLeast15, type Profile } from "../shared/profile.ts";
import type { SessionMeta } from "../shared/types.ts";
import type { StartConfig } from "./session-start.ts";

export const FREE_OFF = "free profiles are not allowed on this server (ALLOW_FREE_PROFILES)";
const fail = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export type ConfinementConfig = Pick<StartConfig, "nfsRoot" | "logRoot" | "localRunDir" | "extraPathRoots" | "runPathRoots" | "wikiRunDirs" | "library" | "scriptRoot" | "allowFreeProfiles" | "orchestration" | "log">;

// The one module that decides what a session may reach beyond its own folders: whether a free profile runs unconfined here, and whether it takes session paths or a workspace.
// The screen (offer), the creation pre-check (checkCreate) and every start (forStart) ask it; the start spec only copies the answer.
export function createConfinement(cfg: ConfinementConfig) {
  const allowFree = !!cfg.allowFreeProfiles;

  const runPathRoots = cfg.runPathRoots ?? [];
  // apart: the other range, by real path at every call. The startup check compares the ranges as configured; a root that is or
  // becomes a link could still make a run path and a folder a session writes the same real folder.
  async function resolveExtra(items: ExtraPath[], profile: string, roots = cfg.extraPathRoots, apart = runPathRoots): Promise<ExtraPath[]> {
    if (!items.length) return [];
    // Registered library sources are read through the library only, and the registry can change, so they are read per call.
    const base = [...extraForbidden(cfg.nfsRoot, cfg.logRoot, cfg.localRunDir, cfg.scriptRoot), ...apart];
    const sources = cfg.library ? await cfg.library.sources() : [];
    try {
      return await resolveExtraPaths(items, roots, [...base, ...sources]);
    } catch (e: any) {
      // The caller sees the same refusal either way; the admin log says when a library source was the reason (no path value).
      if (sources.length && e?.statusCode === 422 && await resolveExtraPaths(items, roots, base).then(() => true, () => false)) {
        cfg.log?.(`profile ${profile}: an extra path overlaps a library source`);
      }
      throw e;
    }
  }

  // A free profile's workspace: any existing absolute folder, no root or forbidden-folder check (its session reaches everything anyway),
  // except inside the run-path range: no session is handed a run path as its working folder (its shell still reaches it, as everything the server account can).
  async function freeWorkspace(ws: string): Promise<string> {
    const real = path.isAbsolute(ws) ? await realpath(ws).catch(() => "") : "";
    if (!real || !(await stat(real)).isDirectory()) throw fail(422, `workspace "${ws}" is not an existing directory`);
    if (runPathRoots.some((r) => inside(real, resolveReal(r)))) throw fail(422, `workspace "${ws}" is inside RUN_PATH_ROOTS`); // a folder holding the range stays allowed
    return real;
  }

  // This server hands tasks out: ALLOW_ORCHESTRATION with ALLOW_FREE_PROFILES (only free profiles delegate).
  const orchestrationOn = !!cfg.orchestration && allowFree;
  // The profile asks for the tool here: a free profile with orchestrate, on a server with both settings.
  const orchestrates = (profile: Profile) => orchestrationOn && profile.free && profile.orchestrate;
  // The one answer to "do this profile's parentless sessions get the delegate tool?": it also needs a place for the [일 나눠 맡기기]
  // block, SYSTEM.md in the agent folder or Pi 1.5+ (APPEND_SYSTEM.md), as session-start.ts writes it.
  const delegates = async (profile: Profile): Promise<boolean> =>
    orchestrates(profile) && (runtimeAtLeast15(profile.runtimeVersion) || (await stat(path.join(profile.agentDir, "SYSTEM.md")).then(() => true, () => false)));

  // What the screen may offer. Never throws: a free profile on a server that does not allow it is answered as a normal profile.
  // Only where this server hands tasks out (otherwise the answer is as before): orchestration true whatever the profile says (the profile
  // editor's switch), orchestrate whether this profile's sessions get the delegate tool.
  async function offer(profile: Profile): Promise<{ roots: string[]; runPathRoots: string[]; sessionPaths: boolean; workspace: boolean; free: boolean; orchestration?: true; orchestrate?: boolean }> {
    const roots = cfg.extraPathRoots, free = profile.free && allowFree;
    return { roots, runPathRoots, sessionPaths: !free && roots.length > 0 && profile.allowSessionPaths, workspace: free || (roots.length > 0 && profile.sessionWorkspace), free,
      ...(orchestrationOn ? { orchestration: true as const, orchestrate: await delegates(profile) } : {}) };
  }

  // Fast errors at creation; every start checks again. The session meta keeps the paths and the workspace as sent.
  async function checkCreate(profile: Profile, input: { extraPaths: ExtraPath[]; workspace?: string | undefined; lot?: string | undefined }): Promise<{ free: boolean }> {
    const free = profile.free;
    if (free && !allowFree) throw fail(422, FREE_OFF);
    if (input.extraPaths.length) {
      if (free || !profile.allowSessionPaths) throw fail(400, "this profile does not take session paths");
      await resolveExtra(input.extraPaths, profile.name);
    }
    if (input.workspace) {
      if (!free && !profile.sessionWorkspace) throw fail(400, "this profile does not take a workspace");
      if (input.lot) throw fail(400, "a workspace session cannot have a lot");
      if (free) await freeWorkspace(input.workspace); else await resolveExtra([{ path: input.workspace, write: true }], profile.name);
    }
    return { free };
  }

  // At every start (a session handed over to another server meets that server's roots). unconfined is true only for a free profile on a server that allows it.
  // A free profile ignores extra paths (its own and the session's) and takes any existing folder as workspace.
  async function forStart(profile: Profile, meta: SessionMeta): Promise<{ unconfined: boolean; extra: ExtraPath[] }> {
    const free = profile.free;
    if (free && !allowFree) throw fail(422, FREE_OFF);
    const own = free ? [] : meta.extraPaths ?? [];
    if (own.length && !profile.allowSessionPaths) throw fail(422, "this profile no longer takes session paths; create a new session");
    if (meta.workspace && !free && !profile.sessionWorkspace) throw fail(422, "this profile no longer takes a workspace; create a new session");
    // The profile's paths and the session's are resolved apart: the item cap is per list, as at creation.
    // The workspace is resolved alone (it does not count toward the item cap) and goes first: extra[0] is its real path.
    const [ws] = !meta.workspace ? [] : free ? [{ path: await freeWorkspace(meta.workspace), write: true }] : await resolveExtra([{ path: meta.workspace, write: true }], profile.name);
    const extra = [...(ws ? [ws] : []), ...(free ? [] : mergeExtraPaths(await resolveExtra(profile.extraPaths, profile.name), await resolveExtra(own, profile.name))).filter((x) => !ws || fold(x.path) !== fold(ws.path))];
    return { unconfined: free, extra };
  }

  // Run paths, at every start: each an existing folder inside RUN_PATH_ROOTS clear of the private folders, the log structurer's run
  // folders and the real EXTRA_PATH_ROOTS (so no session is given it to write; a free profile too: only its PATH changes, but the folder
  // rule is the same). Checked one by one, so the reason names the folder; real paths.
  async function runPaths(profile: Profile): Promise<string[]> {
    if (!profile.pathDirs.length) return [];
    if (!runPathRoots.length) throw fail(422, "run paths are not enabled on this server (RUN_PATH_ROOTS)");
    const out: string[] = [];
    for (const d of profile.pathDirs) {
      const [x] = await resolveExtra([{ path: d }], profile.name, runPathRoots, [...cfg.extraPathRoots, ...(cfg.wikiRunDirs ?? [])]).catch(() => { throw fail(422, `run path "${d}" is not an existing directory inside an allowed root`); });
      out.push(x!.path);
    }
    return out;
  }

  return { offer, checkCreate, forStart, orchestrates, delegates, runPaths };
}
