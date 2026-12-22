import path from "node:path";

/**
 * The environment additions of the installed app: the tools it ships (rg and fd for Pi's grep and find; on Linux git and xdg-open too) last on PATH, so the PC's own win,
 * and on Linux the data folder (settings schema, MIME types) linux/link-libs.sh filled when the PC has no GTK.
 * @param {{ env: NodeJS.ProcessEnv, resourcesPath: string, exists: (file: string) => boolean, platform?: string }} o
 * @returns {Record<string, string>}
 */
export function bundledEnv({ env, resourcesPath, exists, platform = process.platform }) {
  const win = platform === "win32", p = win ? path.win32 : path.posix;
  const dir = p.join(resourcesPath, win ? "windows" : "linux"), bin = p.join(dir, "bin"), share = p.join(dir, "share");
  if (!exists(bin)) return {};
  return {
    PATH: [env.PATH || (win ? "" : "/usr/local/bin:/usr/bin:/bin"), bin].filter(Boolean).join(p.delimiter),
    ...(!win && exists(p.join(share, "mime", "mime.cache")) ? { XDG_DATA_DIRS: [env.XDG_DATA_DIRS || "/usr/local/share:/usr/share", share].join(":") } : {}),
  };
}
