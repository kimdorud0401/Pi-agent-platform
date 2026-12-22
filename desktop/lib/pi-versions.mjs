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
  "--workspaces=false", // else npm keeps walking up from pkg\ and adopts an ancestor folder whose package.json lists pkg as a workspace, and with it that folder's .npmrc
  `--registry=${registry}`, `--cache=${path.join(work, "cache")}`, `--userconfig=${path.join(work, "user-npmrc")}`, `--globalconfig=${path.join(work, "global-npmrc")}`,
  ...(retryMs ? [`--fetch-retry-mintimeout=${retryMs}`, `--fetch-retry-maxtimeout=${retryMs}`] : []),
];

/** scheme, host and path of an address; no credentials, query or fragment (it goes into a log). */
const plainUrl = (s) => { try { const u = new URL(s); return `${u.protocol}//${u.host}${u.pathname}`; } catch { return "(주소 형식이 아님)"; } };

/**
 * Why the package-lock.json npm wrote must not be accepted, or "" when it may. Versions other than the bundled one have no lock of ours, so a
 * dependency may name any address; npm then fetches a URL tarball or a git repository without an integrity value. Required: the entry of the Pi
 * package itself with `version`. Allowed: the root "", every entry with a `resolved` under `registry` and a non-empty `integrity`, and an entry
 * npm marks `inBundle` (it comes out of its parent's tarball and has neither field) only when it lies under a parent entry that passed itself.
 * Refused: everything else, also optional entries without `resolved` and `link` entries (a local path).
 * @param {string | null} lockText the file's text, null when it could not be read
 * @param {string} registry
 * @param {string} version the Pi version that was asked for
 */
export function lockProblem(lockText, registry, version) {
  let packages;
  try { packages = JSON.parse(lockText ?? "").packages; } catch { return "package-lock.json을 읽지 못했습니다."; }
  if (!packages || typeof packages !== "object") return "package-lock.json에 패키지 목록이 없습니다.";
  if (packages[`node_modules/${PI_PKG}`]?.version !== version) return `Pi 패키지 ${version} 항목이 없습니다.`;
  const passed = new Set();
  for (const key of Object.keys(packages).sort((a, b) => a.length - b.length)) { // a parent's key is a prefix of its children's, so it comes first
    const e = packages[key];
    if (key === "") continue;
    if (e?.link === true) return `${key}: 다른 폴더를 가리키는 연결입니다.`;
    if (e?.inBundle === true) {
      const i = key.lastIndexOf("node_modules/");
      if (i < 1 || !passed.has(key.slice(0, i - 1))) return `${key}: 묶음 안의 항목인데 그것을 담은 패키지가 검사를 통과하지 못했습니다.`;
    } else {
      if (typeof e?.resolved !== "string" || !e.resolved.startsWith(registry)) return `${key}: 받은 곳이 ${registry} 밖입니다(${e?.resolved === undefined ? "없음" : plainUrl(e.resolved)}).`;
      if (typeof e.integrity !== "string" || !e.integrity) return `${key}: 무결성 값이 없습니다.`;
    }
    passed.add(key);
  }
  return "";
}

/** The sentence for a version folder that exists without cli.js. It may be someone's manual install (tools/single-node.mjs assumes so too), so the app never touches it. */
export const incompleteProblem = (version, dir) =>
  `${path.join("runtime", "pi", version)} 폴더(${dir})가 있지만 설치가 끝나지 않았습니다. 앱은 이 폴더를 건드리지 않으니 직접 마저 설치하거나 지운 뒤 새로고침하세요.`;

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

/**
 * Profile names (folder names under `profilesDir`) by the runtimeVersion their profile.json names. A folder without profile.json is not a profile,
 * as the gateway sees it (src/shared/profile.ts listProfiles). A profile.json that cannot be read or parsed is skipped, or with `strict` (the decision
 * to remove a version) it throws an Error whose message is the sentence for the screen, as does an unreadable `profilesDir`; a missing one is "none".
 * @param {string} profilesDir
 * @param {boolean} [strict]
 */
export function profilesByVersion(profilesDir, strict = false) {
  /** @type {Map<string, string[]>} */
  const out = new Map();
  let names;
  try { names = readdirSync(profilesDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); }
  catch (e) {
    if (strict && e?.code !== "ENOENT") throw new Error(`프로파일 폴더(${profilesDir})를 읽지 못해 그 버전을 쓰는 프로파일이 있는지 알 수 없습니다. 지우지 않았습니다. 그 폴더를 고치거나 지운 뒤 다시 하세요.`);
    return out;
  }
  for (const n of names) {
    const file = path.join(profilesDir, n, "profile.json");
    if (!isFile(file)) continue;
    let v;
    try { v = JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, "")).runtimeVersion; }
    catch { if (strict) throw new Error(`프로파일 폴더(${path.join(profilesDir, n)})의 profile.json을 읽지 못해 그 버전을 쓰는지 알 수 없습니다. 지우지 않았습니다. 그 프로파일을 고치거나 지운 뒤 다시 하세요.`); continue; }
    if (typeof v === "string") out.set(v, [...(out.get(v) ?? []), n]);
  }
  return out;
}
