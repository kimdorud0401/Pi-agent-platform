// Builds the installer of the system it runs on (Windows: NSIS .exe, Linux: .rpm for RHEL 8 and later; the node, npm and native packages of this PC go in, so neither is built on the other): check the sources -> web and app screen builds -> stage the platform, the app screen and the bundled packages -> npm ci --omit=dev in the stage (and --ignore-scripts --omit=peer for pi-subagents) -> this Node (node.exe or node) and its npm -> electron-builder -> compare stage and package.
// usage: npm --prefix desktop run dist [-- patch|minor|major|same]   (default patch; same keeps the number, for the second system's installer of one version)
// The version number goes up first (desktop/package.json and desktop/package-lock.json); a build that fails afterwards puts both files back. Commit them after a build that worked.
// Writes in the repo: web/ and desktop/web/ node_modules and dist (the build scripts run npm ci), desktop/stage and desktop/dist (both emptied first).
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { missingLibs } from "../lib/linux-parts.mjs";
import { lockText, nextVersion, packageText } from "../lib/app-version.mjs";
import { piPinProblem } from "../lib/pi-pin.mjs";
import { nodeProblem } from "../lib/portable-node.mjs";
import { PRUNED_FILES, pruneSubagents } from "../lib/prune-subagents.mjs";
import { stageWindowsTools } from "./windows-tools.mjs";
import { neededLibs, stageLinuxParts } from "./linux-parts.mjs";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repo = path.resolve(desktop, "..");
const stage = path.join(desktop, "stage");
const platform = path.join(stage, "platform");
const appWeb = path.join(stage, "app-web");
const bundled = path.join(stage, "bundled");
const WIN = process.platform === "win32";
// The app installs other Pi versions with this npm and node (desktop/lib/pi-manager.mjs). On both systems node lies beside node_modules/npm, the layout of a Node install on Windows.
const nodeDir = path.join(stage, "node");
const npmSrc = path.join(path.dirname(process.execPath), ...(WIN ? [] : ["..", "lib"]), "node_modules", "npm");
const die = (msg) => { console.error(`[dist] ${msg}`); process.exit(1); };
// Puts package.json and package-lock.json back as they were when the process ends in failure (die, a throw, a failed child, Ctrl-C).
let undo;
process.on("exit", (code) => { if (code !== 0) undo?.(); });
process.on("SIGINT", () => process.exit(130));
const run = (cmd, args, cwd, env = process.env) => {
  console.log(`[dist] ${cmd} ${args.join(" ")}   (in ${cwd})`);
  const r = spawnSync([cmd, ...args].join(" "), { cwd, env, stdio: "inherit", shell: true }); // npm and npx are .cmd files on Windows
  if (r.status !== 0) die(`${cmd} ${args.join(" ")} failed (${r.status ?? r.signal})`);
};

// Files that are in the stage but may be missing from the package without harm. Name each one here.
const MAY_BE_MISSING = new Set([".gitkeep"]); // electron-builder drops these empty marker files of dependency test folders

const kind = process.argv[2] ?? "patch";
if (process.argv.length > 3 || !["patch", "minor", "major", "same"].includes(kind)) die(`unknown argument "${process.argv.slice(2).join(" ")}"; use: npm --prefix desktop run dist [-- patch|minor|major|same]`);
if (!WIN && !(process.platform === "linux" && process.arch === "x64")) die(`installers are built on Windows or on 64-bit Linux (x64), not on ${process.platform} ${process.arch}`);
if (!WIN) process.umask(0o022); // the package belongs to root: what the build writes must be readable for every account

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 19)) die(`this Node is ${process.versions.node}; the node shipped in the installer is this one and the platform needs 22.19 or newer`);
if (!WIN) {
  const problem = nodeProblem({ exec: process.execPath, file: readFileSync(process.execPath), variables: process.config.variables });
  if (problem) die(problem);
  if (spawnSync("rpmbuild", ["--version"]).status !== 0) die("rpmbuild is missing; install it with: sudo dnf install rpm-build (Ubuntu: sudo apt install rpm)");
  for (const c of ["curl", "rpm2cpio", "cpio", "readelf"]) if (spawnSync("sh", ["-c", `command -v ${c}`]).status !== 0) die(`${c} is missing; it unpacks the libraries that go into the package (curl, rpm, cpio, binutils)`);
}
if (!existsSync(path.join(npmSrc, "bin", "npm-cli.js")) || !existsSync(path.join(npmSrc, "LICENSE"))) die(`${npmSrc} has no bin/npm-cli.js or LICENSE; the installer ships this Node's own npm`);
// npm reads its own npmrc whatever the command line says, so a token, proxy or scoped registry added there on this PC would ship to every app.
const NPMRC = WIN ? "prefix=${APPDATA}\\npm" : ""; // what the Node installer for Windows puts there; the Linux archive has no such file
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

// Links stay as written: by default cpSync turns node_modules/.bin's relative links into absolute ones, which would point into this repo.
const COPY = { recursive: true, verbatimSymlinks: true };
rmSync(stage, { recursive: true, force: true });
mkdirSync(platform, { recursive: true });
for (const p of ["src", "extensions", "skills", "package.json", "package-lock.json", "single-node.env.example", path.join("tools", "single-node.mjs"), path.join("tools", "pi-runtime"), path.join("web", "dist")]) {
  cpSync(path.join(repo, p), path.join(platform, p), COPY);
}
cpSync(path.join(desktop, "web", "dist"), appWeb, COPY); // outside platform/, which stays the server as it is
run("npm", ["ci", "--omit=dev"], platform); // in the stage, never in the repo
// Third-party packages by path (desktop/lib/bundled.mjs): the vendored superpowers as it is; pi-subagents is installed from its lock file in the stage (a dev run's node_modules is left out).
cpSync(path.join(desktop, "bundled"), bundled, { ...COPY, filter: (src) => !path.relative(path.join(desktop, "bundled"), src).split(path.sep).includes("node_modules") });
run("npm", ["ci", "--ignore-scripts", "--omit=peer"], path.join(bundled, "pi-subagents")); // no install scripts of third-party code run
// The built-in agents that start other vendors' CLIs (claude, codex, cursor) are not shipped. Fewer than expected means the package layout changed.
const pruned = pruneSubagents(path.join(bundled, "pi-subagents", "node_modules", "pi-subagents"));
if (pruned.length !== PRUNED_FILES.length) die(`pruned ${pruned.length} of ${PRUNED_FILES.length} pi-subagents agent files; the package layout changed, review desktop/lib/prune-subagents.mjs`);
mkdirSync(path.join(nodeDir, "node_modules"), { recursive: true });
copyFileSync(process.execPath, path.join(nodeDir, WIN ? "node.exe" : "node"));
cpSync(npmSrc, path.join(nodeDir, "node_modules", "npm"), COPY); // with its LICENSE (Artistic-2.0) and its dependencies' licence files

rmSync(path.join(desktop, "dist"), { recursive: true, force: true }); // an earlier build's files must not pass the comparison below
const list = (dir, base = dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? list(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name))]));
const env = { ...process.env };
if (WIN) {
  console.log("[dist] rg.exe and fd.exe (desktop/windows-tools.json)");
  try { stageWindowsTools({ desktop, stage }); } catch (e) { die(e.message); }
}
let needed = {}; // Linux: what each shipped library and tool asks the loader for
if (!WIN) {
  console.log("[dist] libraries, tools and fonts for a PC without a package repository (desktop/linux-packages.json)");
  try { needed = stageLinuxParts({ desktop, stage }); } catch (e) { die(e.message); }
  // electron-builder's fpm sets LD_LIBRARY_PATH to its own OpenSSL, with which RHEL 8's rpmbuild does not start: an rpmbuild first on PATH drops it.
  const shims = path.join(stage, "shims"), real = (process.env.PATH ?? "").split(path.delimiter).map((d) => path.resolve(d, "rpmbuild")).find((f) => existsSync(f));
  mkdirSync(shims);
  writeFileSync(path.join(shims, "rpmbuild"), `#!/bin/sh\nunset LD_LIBRARY_PATH\nexec '${real}' "$@"\n`, { mode: 0o755 });
  env.PATH = `${shims}${path.delimiter}${env.PATH}`;
  // Installed files belong to root, so each must be readable for others (a clone made with umask 077 is not), and a link must stay inside the package.
  for (const e of readdirSync(stage, { withFileTypes: true, recursive: true })) {
    const f = path.join(e.parentPath, e.name);
    if (e.isSymbolicLink()) { const to = readlinkSync(f); if (path.isAbsolute(to) || !existsSync(f)) die(`${f} links to ${to}, which will not exist on another PC`); continue; }
    const mode = lstatSync(f).mode & 0o777;
    chmodSync(f, mode | 0o444 | (e.isDirectory() || mode & 0o100 ? 0o111 : 0));
  }
}
run("npx", ["--no-install", "electron-builder", ...(WIN ? ["--win", "nsis"] : ["--linux", "rpm"])], desktop, env);

for (const dir of ["platform", "app-web", "bundled", "node", WIN ? "windows" : "linux"]) {
  const staged = list(path.join(stage, dir)), have = new Set(list(path.join(desktop, "dist", WIN ? "win-unpacked" : "linux-unpacked", "resources", dir)));
  const missing = staged.filter((f) => !have.has(f) && !MAY_BE_MISSING.has(path.basename(f)));
  console.log(`[dist] ${dir} files: stage ${staged.length}, package ${have.size}`);
  if (missing.length) die(`${missing.length} files of stage/${dir} are not in the package:\n${missing.slice(0, 50).join("\n")}${missing.length > 50 ? "\n..." : ""}`);
}
if (!WIN) {
  const out = path.join(desktop, "dist", "linux-unpacked"), lacks = missingLibs({ ...needed, "magenta-cowork": neededLibs(path.join(out, "magenta-cowork")) }, readdirSync(out));
  if (lacks.length) die(`a minimal RHEL 8 has no such library and the package does not bring it (desktop/lib/linux-parts.mjs, desktop/linux-packages.json):\n${lacks.join("\n")}`);
}
undo = undefined; // the build worked: the new number stays
console.log(`[dist] done: desktop/dist/ (version ${after}; commit desktop/package.json and desktop/package-lock.json)`);
