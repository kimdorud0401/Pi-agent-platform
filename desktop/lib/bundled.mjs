import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

/** On/off a package has until the user changes it. */
// pi-subagents is shipped but off: its background sub-agents start parent turns the platform does not track (see docs/subagent-cautions.md).
export const DEFAULT_ON = { superpowers: true, "pi-subagents": false };

const fwd = (p) => p.split(path.sep).join("/");
const same = (a, b) => typeof a === "string" && typeof b === "string" && a.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase() === b.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
const isFile = (f) => { try { return statSync(f).isFile(); } catch { return false; } };
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const sourceOf = (entry) => (typeof entry === "string" ? entry : isObj(entry) ? entry.source : undefined);

/** The packages the app ships. `dir` is the folder Pi reads; `entry` is what goes into settings.json's packages (a plain path). */
const PACKAGES = [
  {
    name: "superpowers",
    dir: (bundled) => path.join(bundled, "superpowers"),
    // the extension (.pi/extensions/superpowers.ts) reads skills/using-superpowers/SKILL.md relative to itself
    intact: (dir) => isFile(path.join(dir, "skills", "using-superpowers", "SKILL.md")) && isFile(path.join(dir, ".pi", "extensions", "superpowers.ts")),
    entry: (source) => source,
  },
  {
    name: "pi-subagents",
    dir: (bundled) => path.join(bundled, "pi-subagents", "node_modules", "pi-subagents"),
    intact: (dir) => {
      try {
        const ext = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"))?.pi?.extensions;
        if (!(Array.isArray(ext) && ext.length > 0 && ext.every((f) => typeof f === "string" && isFile(path.resolve(dir, f))))) return false;
        // every package the committed lock file lists must be installed (a half-copied node_modules would load and then fail)
        const root = path.resolve(dir, "..", "..");
        const locked = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8")).packages;
        return isObj(locked) && Object.keys(locked).every((k) => k === "" || isFile(path.join(root, k, "package.json")));
      } catch { return false; }
    },
    entry: (source) => source,
  },
];

/** The parsed JSON object of a file, or undefined when it does not exist. Throws when it is unreadable or not an object. */
function readObject(file) {
  if (!existsSync(file)) return undefined;
  let v;
  try { v = JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, "")); } catch (e) { throw new Error(`${file} is not readable JSON (${e.message})`); }
  if (!isObj(v)) throw new Error(`${file} is not a JSON object`);
  return v;
}

function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, file);
}

/** The marker's record of one package: { path: where the app wrote its entry (null: none now), on?: set by a toggle, a removal or by hand, else the default applies }. A record without path counts as path null. A record of the wrong shape is logged and counts as no record. */
const record = (marker, name, log) => {
  const r = marker.packages?.[name];
  if (r === undefined) return undefined;
  if (isObj(r) && (r.on === undefined || typeof r.on === "boolean") && (r.path === undefined || r.path === null || typeof r.path === "string")) return { path: r.path ?? null, on: r.on };
  log(`[bundled] marker record for ${name} has the wrong shape (want { "on": true|false }): ignored`);
  return undefined;
};

/**
 * Puts the bundled packages into the free profile's agent/settings.json (by path, nothing copied) and keeps the marker file in step.
 * Only a profile whose profile.json says free: true is touched. Never throws: a problem is logged as one line and the files stay as they were.
 * Per package: on and intact -> its entry is there (an old path of the app's own entry is replaced); off or not intact -> the entry the app wrote is removed;
 * the app wrote an entry that is no longer in settings.json -> the user removed it: the package is off and stays off.
 * @param {{ bundledDir: string, profileDir: string, markerFile: string, log: (line: string) => void }} o
 * @param {{ name: string, on: boolean }} [force] a toggle: this package's on/off is set from `on` (no removal check)
 * @returns {{ name: string, on: boolean, intact: boolean, attached: boolean }[] | null} null when nothing was done
 */
export function attachBundled({ bundledDir, profileDir, markerFile, log }, force) {
  try { return apply({ bundledDir, profileDir, markerFile, log }, force); } catch (e) { log(`[bundled] skipped: ${e?.message ?? e}`); return null; }
}

function apply({ bundledDir, profileDir, markerFile, log }, force) {
  const profileFile = path.join(profileDir, "profile.json");
  const profile = readObject(profileFile);
  if (profile?.free !== true) return null;
  const settingsFile = path.join(profileDir, "agent", "settings.json");
  const settings = readObject(settingsFile) ?? {};
  if (settings.packages !== undefined && !Array.isArray(settings.packages)) throw new Error(`${settingsFile}: packages is not a list`);
  const marker = readObject(markerFile) ?? {};
  if (marker.packages !== undefined && !isObj(marker.packages)) throw new Error(`${markerFile}: packages is not an object`);

  const freshSettings = settings.packages === undefined; // no settings.json or no packages list (profile recreated): a marker path then says nothing about the user
  const packages = [...(settings.packages ?? [])];
  const next = { packages: {}, piExtensionsSet: marker.piExtensionsSet === true };
  const result = [], attachedBy = {};
  for (const p of PACKAGES) {
    const dir = p.dir(bundledDir), source = fwd(path.resolve(dir));
    const rec = record(marker, p.name, log);
    const intact = p.intact(dir);
    const find = () => packages.findIndex((e) => same(sourceOf(e), source) || (rec?.path != null && same(sourceOf(e), rec.path)));
    let at = find();
    // The app's entry: the path the marker recorded, or a plain string for the current bundled path (so "off" removes it however the marker was edited).
    // An object entry (filters) the marker does not record is the user's: never changed, never removed.
    const owned = at < 0 || (rec?.path != null && same(sourceOf(packages[at]), rec.path)) || (typeof packages[at] === "string" && same(packages[at], source));
    let on = force?.name === p.name ? force.on : (rec?.on ?? DEFAULT_ON[p.name]);
    let explicit = force?.name === p.name || rec?.on !== undefined;
    if (force?.name !== p.name && rec?.path != null && at < 0 && !freshSettings) { on = false; explicit = true; } // the app wrote it and it is gone: the user removed it
    let path_ = null;
    const attached = on && intact;
    if (attached) {
      if (at < 0) { packages.push(p.entry(source)); at = packages.length - 1; }
      else if (owned && !same(sourceOf(packages[at]), source)) packages[at] = p.entry(source);
      if (owned) path_ = source;
    } else if (at >= 0 && owned) packages.splice(at, 1);
    next.packages[p.name] = explicit ? { path: path_, on } : { path: path_ };
    attachedBy[p.name] = attached;
    result.push({ name: p.name, on, intact, attached });
  }

  // Both packages carry an extension (superpowers' injection needs it), and Pi loads packages' extensions only when the profile's piExtensions is true. Turned on once, never set back.
  // A recreated profile (no packages list) counts as a first application again, although the marker says it was set once.
  let profileOut;
  if (PACKAGES.some((p) => attachedBy[p.name]) && (!next.piExtensionsSet || freshSettings)) {
    if (profile.piExtensions !== true) profileOut = { ...profile, piExtensions: true };
    next.piExtensionsSet = true;
  }

  const same_ = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (!same_(packages, settings.packages ?? [])) writeJson(settingsFile, { ...settings, packages });
  if (profileOut) writeJson(profileFile, profileOut);
  if (!same_(next, { packages: marker.packages ?? {}, piExtensionsSet: marker.piExtensionsSet === true })) writeJson(markerFile, { ...marker, ...next });
  return result;
}

/** One log line for each package that is on but not intact (so it was not attached), from attachBundled's result. */
export const droppedLines = (result) => (result ?? []).filter((r) => r.on && !r.intact).map((r) => `[bundled] ${r.name} is on but its files are not intact: not attached`);

/** What a settings toggle shows: each package's on/off from the marker (or its default) and whether its files are all there. */
export function bundledState({ bundledDir, markerFile }) {
  let marker = {};
  try { marker = readObject(markerFile) ?? {}; } catch {}
  return PACKAGES.map((p) => ({ name: p.name, on: record(marker, p.name, () => {})?.on ?? DEFAULT_ON[p.name], intact: p.intact(p.dir(bundledDir)) }));
}

/** Turns one package on or off in the free profile at once. Same inputs and result as attachBundled. */
export const setBundledOn = (o, name, on) => {
  if (!PACKAGES.some((p) => p.name === name)) throw new Error(`unknown bundled package: ${name}`);
  return attachBundled(o, { name, on });
};
