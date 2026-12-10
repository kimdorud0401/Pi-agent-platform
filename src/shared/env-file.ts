import { parseEnv } from "node:util";

const BOM = /^\uFEFF/;
// ":/%~@" let an http(s) address through (EXTENSION_NPM_REGISTRY); none of them is special to the parser, and "#", quotes and spaces still are not.
export const SAFE = /^[A-Za-z0-9._:/%~@-]+$/;

/** The active KEY=VALUE pairs of a settings file, read as the runner (tools/single-node.mjs) reads it. */
export function readKeys(text: string): Record<string, string> {
  return parseEnv(text.replace(BOM, "")) as Record<string, string>;
}

/**
 * Sets each key's active line, or appends one when the key is absent or only commented out. Other lines stay as they are.
 * Values are limited to safe characters, so no quoting is needed. A leading BOM is kept.
 */
export function setKeys(text: string, values: Record<string, string>): string {
  const bom = BOM.exec(text)?.[0] ?? ""; // off while editing, or it would hide the first key from "^KEY="
  text = text.replace(BOM, "");
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  for (const [key, value] of Object.entries(values)) {
    if (!SAFE.test(value)) throw new Error(`unsafe value for ${key}`);
    const active = new RegExp(`^${key}=.*$`, "gm"); // "." stops before \r, so CRLF endings stay
    if (active.test(text)) text = text.replace(active, () => `${key}=${value}`);
    else text = `${text === "" || text.endsWith("\n") ? text : text + eol}${key}=${value}${eol}`;
  }
  return bom + text;
}

/** Removes the active line of each key; commented-out lines and other lines stay. */
export function removeKeys(text: string, keys: string[]): string {
  const bom = BOM.exec(text)?.[0] ?? "";
  text = text.replace(BOM, "");
  for (const key of keys) text = text.replace(new RegExp(`^[ \\t]*(?:export[ \\t]+)?${key}[ \\t]*=.*(\\r?\\n|$)`, "gm"), "");
  return bom + text;
}
