import path from "node:path";

/**
 * The one place the packaged app and a development run differ.
 * Packaged: the node (node.exe on Windows, with npm beside it on every system), platform folder, app screen folder and bundled packages folder the installer ships next to the app.
 * Development: the repo, the node on PATH, desktop/web/dist and desktop/bundled; npmCli is null there and means the npm beside that node (pi-manager.mjs finds it).
 * @param {{ packaged: boolean, resourcesPath: string, repoDir: string, platform?: string }} o
 */
export const runtimeLayout = ({ packaged, resourcesPath, repoDir, platform = process.platform }) =>
  packaged
    ? { nodeExe: path.join(resourcesPath, "node", platform === "win32" ? "node.exe" : "node"), npmCli: path.join(resourcesPath, "node", "node_modules", "npm", "bin", "npm-cli.js"), platformDir: path.join(resourcesPath, "platform"), appWebDir: path.join(resourcesPath, "app-web"), bundledDir: path.join(resourcesPath, "bundled") }
    : { nodeExe: "node", npmCli: null, platformDir: repoDir, appWebDir: path.join(repoDir, "desktop", "web", "dist"), bundledDir: path.join(repoDir, "desktop", "bundled") };

/**
 * Whether cowork.env points WEB_DIR at the app screen: whenever its folder has index.html. Without it the gateway serves the web screen.
 * @param {{ appWebDir: string, exists: (file: string) => boolean }} o
 */
export const useAppWeb = ({ appWebDir, exists }) => exists(path.join(appWebDir, "index.html"));
