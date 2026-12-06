import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

// Which Pi versions the app may install and remove, and how npm is run for it. Pure apart from the two folder readers at the end.

export const PI_PKG = "@earendil-works/pi-coding-agent";
/** cli.js under a version folder: the gateway lists a folder as installed when this file is there (src/gateway/admin.ts, runtimeInstalled). */
export const PI_CLI = path.join("node_modules", ...PI_PKG.split("/"), "dist", "bundle", "cli.js");
export const REGISTRY = "https://registry.npmjs.org/";
/** The versions the platform was tested with. Every other version is shown as untested. */
export const TESTED = ["1.5.2", "1.8.0"];
const MIN = "1.5.0";

/** [major, minor, patch] of a stable x.y.z without leading zeros, else null. Nothing else may reach a path or a command line. */
export function parseVersion(s) {
  const m = typeof s === "string" ? /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.exec(s) : null;
  return m ? m.slice(1).map(Number) : null;
}

/** Numeric order of two version names; a name that is not x.y.z sorts after every x.y.z, by its text. */
export function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return x ? -1 : y ? 1 : a < b ? -1 : a > b ? 1 : 0;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

const newestFirst = (a, b) => compareVersions(b, a);

/** A version the app may install: stable x.y.z at or above 1.5.0. */
export const eligible = (s) => !!parseVersion(s) && compareVersions(s, MIN) >= 0;

/** The registry's version names the app offers, newest first. */
export const eligibleVersions = (names) => names.filter(eligible).sort(newestFirst);

/**
 * Why `version` may not be removed, or "" when it may.
 * @param {{ version: string, installed: string[], bundled: string, usedBy: string[] }} o
 */
export function removalProblem({ version, installed, bundled, usedBy }) {
  if (!installed.includes(version)) return "설치되어 있지 않은 버전입니다.";
  if (version === bundled) return "앱에 포함된 버전이라 지울 수 없습니다. 지워도 다음에 켤 때 다시 설치됩니다.";
  if (installed.length < 2) return "하나뿐인 버전이라 지울 수 없습니다.";
  if (usedBy.length) return `프로파일 ${usedBy.join(", ")}이(가) 이 버전을 씁니다. 그 프로파일의 런타임 버전을 먼저 바꾸세요.`;
  return "";
}

/**
 * The npm command line after node.exe. Every config file npm would read is replaced by an empty one, the registry and the cache are fixed,
 * and no package script runs. Integrity checking has no switch here; npm checks each tarball against the registry's value.
 * `work` holds the cache and the two empty files (npm refuses one file for both). `retryMs` is for the tests only: npm's own waits
 * between retries (10 s, then 60 s) make a bad tarball take 140 s to fail.
 * @param {{ npmCli: string, registry: string, work: string, retryMs?: number }} o
 */
export const npmArgs = ({ npmCli, registry, work, retryMs }) => [
  npmCli, "install", "--ignore-scripts", "--no-audit", "--no-fund", "--omit=dev", "--no-update-notifier", "--no-progress",
  `--registry=${registry}`, `--cache=${path.join(work, "cache")}`, `--userconfig=${path.join(work, "user-npmrc")}`, `--globalconfig=${path.join(work, "global-npmrc")}`,
  ...(retryMs ? [`--fetch-retry-mintimeout=${retryMs}`, `--fetch-retry-maxtimeout=${retryMs}`] : []),
];

// What Windows and Node need to start; nothing that npm or Node reads as configuration (npm_config_*, NODE_OPTIONS, *_PROXY, PATH).
const KEEP = ["SystemRoot", "windir", "ComSpec", "PATHEXT", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS"];

/**
 * npm's environment: the KEEP names from `base` (matched without case, as Windows does) and a home of its own, so no user's
 * .npmrc, npm folder or temp folder is found through HOME, USERPROFILE or APPDATA.
 * @param {Record<string, string | undefined>} base
 * @param {string} home
 */
export function npmEnv(base, home) {
  const env = {};
  for (const k of KEEP) {
    const hit = Object.keys(base).find((b) => b.toLowerCase() === k.toLowerCase());
    if (hit && base[hit] !== undefined) env[k] = base[hit];
  }
  const tmp = path.join(home, "tmp");
  return { ...env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, "AppData", "Roaming"), LOCALAPPDATA: path.join(home, "AppData", "Local"), TEMP: tmp, TMP: tmp };
}

/** The version folders under `piRoot` that have cli.js, newest first; the gateway lists the same ones. */
export function installedVersions(piRoot) {
  let names;
  try { names = readdirSync(piRoot); } catch { return []; }
  return names.filter((n) => /^[0-9A-Za-z._-]+$/.test(n) && n !== "." && n !== ".." && isFile(path.join(piRoot, n, PI_CLI))).sort(newestFirst);
}

const isFile = (f) => { try { return statSync(f).isFile(); } catch { return false; } };

/** Profile names (folder names under `profilesDir`) by the runtimeVersion their profile.json names. A missing or broken profile.json is skipped. */
export function profilesByVersion(profilesDir) {
  /** @type {Map<string, string[]>} */
  const out = new Map();
  let names;
  try { names = readdirSync(profilesDir).sort(); } catch { return out; }
  for (const n of names) {
    let v;
    try { v = JSON.parse(readFileSync(path.join(profilesDir, n, "profile.json"), "utf8").replace(/^﻿/, "")).runtimeVersion; } catch { continue; }
    if (typeof v === "string") out.set(v, [...(out.get(v) ?? []), n]);
  }
  return out;
}
