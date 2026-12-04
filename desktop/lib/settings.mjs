import path from "node:path";

const fwd = (p) => p.split(path.sep).join("/");

/**
 * The values the app writes into cowork.env on every start.
 * @param {string} dataDir absolute data folder
 * @param {number} gatewayPort
 * @param {number} agentPort
 * @returns {Record<string, string>}
 */
export function ownedSettings(dataDir, gatewayPort, agentPort) {
  const at = (...p) => fwd(path.resolve(dataDir, ...p));
  return {
    NFS_ROOT: at("nfs"),
    LOG_ROOT: at("lot-logs"),
    RUN_LOG_DIR: at("logs"),
    LOCAL_RUN_DIR: at("run"),
    WIKI_RUN_DIR: at("wiki-run"),
    GATEWAY_PORT: String(gatewayPort),
    AGENT_PORT: String(agentPort),
    PUBLIC_URL: gatewayUrl(gatewayPort),
    LISTEN_HOST: "127.0.0.1",
    ALLOW_FREE_PROFILES: "1",
  };
}

/** The address the window loads; PUBLIC_URL must be this same string (the gateway checks the origin of writes). */
export const gatewayUrl = (gatewayPort) => `http://127.0.0.1:${gatewayPort}`;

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
    if (active.test(text)) text = text.replace(active, () => `${key}=${value}`);
    else text = `${text === "" || text.endsWith("\n") ? text : text + eol}${key}=${value}${eol}`;
  }
  return text;
}
