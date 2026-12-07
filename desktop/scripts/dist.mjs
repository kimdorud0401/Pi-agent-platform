// Builds the installer: check the sources -> web and app screen builds -> stage the platform, the app screen and the bundled packages -> npm ci --omit=dev in the stage (and --ignore-scripts --omit=peer for pi-subagents) -> node.exe and its npm -> electron-builder -> compare stage and package.
// usage: npm --prefix desktop run dist [-- patch|minor|major]   (default patch)
// The version number goes up first (desktop/package.json and desktop/package-lock.json); a build that fails afterwards puts both files back. Commit them after a build that worked.
// Writes in the repo: web/ and desktop/web/ node_modules and dist (the build scripts run npm ci), desktop/stage and desktop/dist (both emptied first).
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lockText, nextVersion, packageText } from "../lib/app-version.mjs";
import { piPinProblem } from "../lib/pi-pin.mjs";
import { PRUNED_FILES, pruneSubagents } from "../lib/prune-subagents.mjs";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repo = path.resolve(desktop, "..");
const stage = path.join(desktop, "stage");
const platform = path.join(stage, "platform");
const appWeb = path.join(stage, "app-web");
const bundled = path.join(stage, "bundled");
// The app installs other Pi versions with this npm and node.exe (desktop/lib/pi-manager.mjs): the layout of a Node install, node.exe beside node_modules/npm.
const nodeDir = path.join(stage, "node");
const npmSrc = path.join(path.dirname(process.execPath), "node_modules", "npm");
const die = (msg) => { console.error(`[dist] ${msg}`); process.exit(1); };
// Puts package.json and package-lock.json back as they were when the process ends in failure (die, a throw, a failed child, Ctrl-C).
let undo;
process.on("exit", (code) => { if (code !== 0) undo?.(); });
process.on("SIGINT", () => process.exit(130));
const run = (cmd, args, cwd) => {
  console.log(`[dist] ${cmd} ${args.join(" ")}   (in ${cwd})`);
  const r = spawnSync([cmd, ...args].join(" "), { cwd, stdio: "inherit", shell: true }); // npm and npx are .cmd files on Windows
  if (r.status !== 0) die(`${cmd} ${args.join(" ")} failed (${r.status ?? r.signal})`);
};

// Files that are in the stage but may be missing from the package without harm. Name each one here.
const MAY_BE_MISSING = new Set([".gitkeep"]); // electron-builder drops these empty marker files of dependency test folders

const kind = process.argv[2] ?? "patch";
if (process.argv.length > 3 || !["patch", "minor", "major"].includes(kind)) die(`unknown argument "${process.argv.slice(2).join(" ")}"; use: npm --prefix desktop run dist [-- patch|minor|major]`);

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 19)) die(`this Node is ${process.versions.node}; the node.exe shipped in the installer is this one and the platform needs 22.19 or newer`);
if (!existsSync(path.join(npmSrc, "bin", "npm-cli.js")) || !existsSync(path.join(npmSrc, "LICENSE"))) die(`${npmSrc} has no bin/npm-cli.js or LICENSE; the installer ships this Node's own npm`);
// npm reads its own npmrc whatever the command line says, so a token, proxy or scoped registry added there on this PC would ship to every app.
const NPMRC = "prefix=${APPDATA}\\npm"; // what the Node installer for Windows puts there
const npmrc = path.join(npmSrc, "npmrc");
if (existsSync(npmrc) && readFileSync(npmrc, "utf8").trim() !== NPMRC) die(`${npmrc} is not the stock "${NPMRC}"; the installer would ship it to every app. Restore it (or reinstall Node) first`);
if (!existsSync(path.join(repo, "tools", "pi-runtime", "node_modules"))) die("tools/pi-runtime/node_modules is missing; install it with: npm run setup:pi");
const readVersion = (file, field) => { try { return JSON.parse(readFileSync(file, "utf8"))[field]; } catch { return undefined; } };
const piDir = path.join(repo, "tools", "pi-runtime");
const piProblem = piPinProblem(readVersion(path.join(piDir, "package.json"), "dependencies")?.["@earendil-works/pi-coding-agent"], readVersion(path.join(piDir, "node_modules", "@earendil-works", "pi-coding-agent", "package.json"), "version"));
if (piProblem) die(piProblem);
// A stray file in a staged folder (or in web/ or desktop/web/, which build the two screens) would ship in the installer. Changed tracked files are built as they are.
const SOURCES = ["desktop/bundled", "src", "extensions", "skills", "tools/single-node.mjs", "tools/pi-runtime", "web", "desktop/web", "package.json", "package-lock.json", "single-node.env.example"];
const EXPECTED = new Set(["!! tools/pi-runtime/node_modules/", "!! web/node_modules/", "!! web/dist/", "!! desktop/web/node_modules/", "!! desktop/web/dist/", "!! desktop/bundled/pi-subagents/node_modules/"]); // installed and built by npm, then staged
const git = spawnSync("git", ["status", "--porcelain", "--ignored", "--", ...SOURCES], { cwd: repo, encoding: "utf8" });
if (git.status !== 0) die(`git status failed (${git.error?.message ?? git.stderr.trim()}); the build checks the staged folders with git`);
const stray = git.stdout.split("\n").filter((l) => /^(\?\?|!!) /.test(l) && !EXPECTED.has(l));
if (stray.length) die(`untracked or ignored files in the folders that go into the installer; move or delete them first:\n${stray.join("\n")}`);

const pkgFile = path.join(desktop, "package.json"), lockFile = path.join(desktop, "package-lock.json");
const pkgBefore = readFileSync(pkgFile, "utf8"), lockBefore = readFileSync(lockFile, "utf8");
const before = JSON.parse(pkgBefore).version, after = nextVersion(before, kind);
const pkgAfter = packageText(pkgBefore, after), lockAfter = lockText(lockBefore, after); // both computed before either is written
undo = () => { writeFileSync(pkgFile, pkgBefore); writeFileSync(lockFile, lockBefore); console.error(`[dist] build failed: version stays ${before}`); };
writeFileSync(pkgFile, pkgAfter);
writeFileSync(lockFile, lockAfter);
console.log(`[dist] version ${before} -> ${after}`);

run("npm", ["run", "build:web"], repo);
run("npm", ["run", "build:app-web"], repo);

rmSync(stage, { recursive: true, force: true });
mkdirSync(platform, { recursive: true });
for (const p of ["src", "extensions", "skills", "package.json", "package-lock.json", "single-node.env.example", path.join("tools", "single-node.mjs"), path.join("tools", "pi-runtime"), path.join("web", "dist")]) {
  cpSync(path.join(repo, p), path.join(platform, p), { recursive: true });
}
cpSync(path.join(desktop, "web", "dist"), appWeb, { recursive: true }); // outside platform/, which stays the server as it is
run("npm", ["ci", "--omit=dev"], platform); // in the stage, never in the repo
// Third-party packages by path (desktop/lib/bundled.mjs): the vendored superpowers as it is; pi-subagents is installed from its lock file in the stage (a dev run's node_modules is left out).
cpSync(path.join(desktop, "bundled"), bundled, { recursive: true, filter: (src) => !path.relative(path.join(desktop, "bundled"), src).split(path.sep).includes("node_modules") });
run("npm", ["ci", "--ignore-scripts", "--omit=peer"], path.join(bundled, "pi-subagents")); // no install scripts of third-party code run
// The built-in agents that start other vendors' CLIs (claude, codex, cursor) are not shipped. Fewer than expected means the package layout changed.
const pruned = pruneSubagents(path.join(bundled, "pi-subagents", "node_modules", "pi-subagents"));
if (pruned.length !== PRUNED_FILES.length) die(`pruned ${pruned.length} of ${PRUNED_FILES.length} pi-subagents agent files; the package layout changed, review desktop/lib/prune-subagents.mjs`);
mkdirSync(path.join(nodeDir, "node_modules"), { recursive: true });
copyFileSync(process.execPath, path.join(nodeDir, "node.exe"));
cpSync(npmSrc, path.join(nodeDir, "node_modules", "npm"), { recursive: true }); // with its LICENSE (Artistic-2.0) and its dependencies' licence files

rmSync(path.join(desktop, "dist"), { recursive: true, force: true }); // an earlier build's files must not pass the comparison below
run("npx", ["--no-install", "electron-builder", "--win", "nsis"], desktop);

const list = (dir, base = dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? list(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name))]));
for (const dir of ["platform", "app-web", "bundled", "node"]) {
  const staged = list(path.join(stage, dir)), have = new Set(list(path.join(desktop, "dist", "win-unpacked", "resources", dir)));
  const missing = staged.filter((f) => !have.has(f) && !MAY_BE_MISSING.has(path.basename(f)));
  console.log(`[dist] ${dir} files: stage ${staged.length}, package ${have.size}`);
  if (missing.length) die(`${missing.length} files of stage/${dir} are not in the package:\n${missing.slice(0, 50).join("\n")}${missing.length > 50 ? "\n..." : ""}`);
}
undo = undefined; // the build worked: the new number stays
console.log(`[dist] done: desktop/dist/ (version ${after}; commit desktop/package.json and desktop/package-lock.json)`);
