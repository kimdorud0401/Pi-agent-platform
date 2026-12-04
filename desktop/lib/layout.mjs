import path from "node:path";

/**
 * The one place the packaged app and a development run differ.
 * Packaged: the node.exe and platform folder the installer ships next to the app. Development: the repo and the node on PATH.
 * @param {{ packaged: boolean, resourcesPath: string, repoDir: string }} o
 */
export const runtimeLayout = ({ packaged, resourcesPath, repoDir }) =>
  packaged ? { nodeExe: path.join(resourcesPath, "node", "node.exe"), platformDir: path.join(resourcesPath, "platform") } : { nodeExe: "node", platformDir: repoDir };
