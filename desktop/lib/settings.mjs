import path from "node:path";

const fwd = (p) => p.split(path.sep).join("/");

/**
 * The data folder when MAGENTA_COWORK_DATA does not name one: %LOCALAPPDATA%\\MagentaCowork, or on Linux $XDG_DATA_HOME/MagentaCowork
 * (~/.local/share/MagentaCowork when it is unset or relative, as the XDG rule says).
 * @param {{ platform: string, env: Record<string, string | undefined>, home: string }} o
 */
export function defaultDataDir({ platform, env, home }) {
  const xdg = env.XDG_DATA_HOME;
  const base = platform === "win32" ? (env.LOCALAPPDATA ?? home) : xdg && path.isAbsolute(xdg) ? xdg : path.join(home, ".local", "share");
  return path.join(base, "MagentaCowork");
}

/** NFS_ROOT of the app: where the server keeps profiles, sessions and the Pi versions (nfs\agent\...). */
export const nfsDir = (dataDir) => path.resolve(dataDir, "nfs");

/**
 * The values the app writes into cowork.env on every start.
 * @param {string} dataDir absolute data folder
 * @param {number} gatewayPort
 * @param {number} agentPort
 * @param {string} [appWebDir] the app screen folder; when given, WEB_DIR points at it
 * @returns {Record<string, string>}
 */
export function ownedSettings(dataDir, gatewayPort, agentPort, appWebDir) {
  const at = (...p) => fwd(path.resolve(dataDir, ...p));
  return {
    NFS_ROOT: fwd(nfsDir(dataDir)),
    LOG_ROOT: at("lot-logs"),
    RUN_LOG_DIR: at("logs"),
    LOCAL_RUN_DIR: at("run"),
    WIKI_RUN_DIR: at("wiki-run"),
    GATEWAY_PORT: String(gatewayPort),
    AGENT_PORT: String(agentPort),
    PUBLIC_URL: gatewayUrl(gatewayPort),
    LISTEN_HOST: "127.0.0.1",
    ALLOW_FREE_PROFILES: "1",
    ALLOW_ORCHESTRATION: "1", // the delegate tool for free profiles with orchestrate (the app screen shows the delegated tasks)
    // A library category may point at any folder of this PC except the private ones (no LIBRARY_ROOTS in the app).
    LIBRARY_ANY_SOURCE: "true",
    // The code repository screen also takes a folder of this PC (C:/...), not only a remote address.
    CODE_LOCAL_REPOS: "true",
    ...(appWebDir ? { WEB_DIR: fwd(path.resolve(appWebDir)) } : {}),
  };
}

/** The address the window loads; PUBLIC_URL must be this same string (the gateway checks the origin of writes). */
export const gatewayUrl = (gatewayPort) => `http://127.0.0.1:${gatewayPort}`;

/**
 * `KEY='value'` as node:util parseEnv (the runner's reader) reads it back unchanged. Unquoted, a value is cut at "#";
 * a quoted one ends at its first closing quote, and in "..." a backslash-n turns into a newline. Throws when no quote fits.
 */
function line(key, value) {
  const q = ["'", "`", '"'].find((c) => !value.includes(c) && !(c === '"' && value.includes("\\n")));
  if (!q || /[\r\n]/.test(value)) throw new Error(`cowork.env에 ${key} 값을 쓸 수 없습니다: ${value}`);
  return `${key}=${q}${value}${q}`;
}

/**
 * Sets each key's active line, or appends one when the key is absent or only commented out. Other lines stay as they are.
 * A BOM is dropped, as the runner (tools/single-node.mjs) does, because it would hide the first key.
 * @param {string} text
 * @param {Record<string, string>} values
 */
export function setKeys(text, values) {
  text = text.replace(/^﻿/, "");
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  for (const [key, value] of Object.entries(values)) {
    const active = new RegExp(`^${key}=.*$`, "gm"); // "." stops before \r, so a CRLF file keeps its endings
    if (active.test(text)) text = text.replace(active, () => line(key, value));
    else text = `${text === "" || text.endsWith("\n") ? text : text + eol}${line(key, value)}${eol}`;
  }
  return text;
}

/**
 * Removes the active line of each key (a commented-out line and other lines stay). A BOM is dropped, as setKeys does.
 * @param {string} text
 * @param {string[]} keys
 */
export function removeKeys(text, keys) {
  text = text.replace(/^﻿/, "");
  for (const key of keys) text = text.replace(new RegExp(`^[ \\t]*(?:export[ \\t]+)?${key}[ \\t]*=.*(\\r?\\n|$)`, "gm"), "");
  return text;
}
