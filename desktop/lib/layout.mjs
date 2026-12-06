import path from "node:path";

/**
 * The one place the packaged app and a development run differ.
 * Packaged: the node.exe (with npm beside it), platform folder and app screen folder the installer ships next to the app.
 * Development: the repo, the node on PATH and desktop/web/dist; npmCli is null there and means the npm beside that node (pi-manager.mjs finds it).
 * @param {{ packaged: boolean, resourcesPath: string, repoDir: string }} o
 */
export const runtimeLayout = ({ packaged, resourcesPath, repoDir }) =>
  packaged
    ? { nodeExe: path.join(resourcesPath, "node", "node.exe"), npmCli: path.join(resourcesPath, "node", "node_modules", "npm", "bin", "npm-cli.js"), platformDir: path.join(resourcesPath, "platform"), appWebDir: path.join(resourcesPath, "app-web") }
    : { nodeExe: "node", npmCli: null, platformDir: repoDir, appWebDir: path.join(repoDir, "desktop", "web", "dist") };

/**
 * Whether cowork.env points WEB_DIR at the app screen: whenever its folder has index.html. Without it the gateway serves the web screen.
 * @param {{ appWebDir: string, exists: (file: string) => boolean }} o
 */
export const useAppWeb = ({ appWebDir, exists }) => exists(path.join(appWebDir, "index.html"));
