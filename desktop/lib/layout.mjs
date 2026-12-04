import path from "node:path";

/**
 * The one place the packaged app and a development run differ.
 * Packaged: the node.exe, platform folder and app screen folder the installer ships next to the app. Development: the repo, the node on PATH and desktop/web/dist.
 * @param {{ packaged: boolean, resourcesPath: string, repoDir: string }} o
 */
export const runtimeLayout = ({ packaged, resourcesPath, repoDir }) =>
  packaged
    ? { nodeExe: path.join(resourcesPath, "node", "node.exe"), platformDir: path.join(resourcesPath, "platform"), appWebDir: path.join(resourcesPath, "app-web") }
    : { nodeExe: "node", platformDir: repoDir, appWebDir: path.join(repoDir, "desktop", "web", "dist") };

/**
 * Whether cowork.env points WEB_DIR at the app screen. Needs the folder's index.html; until the switch-over a development run also needs MAGENTA_COWORK_APP_SCREEN=1.
 * @param {{ appWebDir: string, packaged: boolean, env: Record<string, string | undefined>, exists: (file: string) => boolean }} o
 */
export const useAppWeb = ({ appWebDir, packaged, env, exists }) =>
  exists(path.join(appWebDir, "index.html")) && (packaged || env.MAGENTA_COWORK_APP_SCREEN === "1");
