// Builds the installer: web build -> stage the platform -> npm ci --omit=dev in the stage -> node.exe -> electron-builder -> compare stage and package.
// usage: npm --prefix desktop run dist
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repo = path.resolve(desktop, "..");
const stage = path.join(desktop, "stage");
const platform = path.join(stage, "platform");
const die = (msg) => { console.error(`[dist] ${msg}`); process.exit(1); };
const run = (cmd, args, cwd) => {
  console.log(`[dist] ${cmd} ${args.join(" ")}   (in ${cwd})`);
  const r = spawnSync([cmd, ...args].join(" "), { cwd, stdio: "inherit", shell: true }); // npm and npx are .cmd files on Windows
  if (r.status !== 0) die(`${cmd} ${args.join(" ")} failed (${r.status ?? r.signal})`);
};

// Files that are in the stage but may be missing from the package without harm. Name each one here.
const MAY_BE_MISSING = new Set([".gitkeep"]); // electron-builder drops these empty marker files of dependency test folders

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 19)) die(`this Node is ${process.versions.node}; the node.exe shipped in the installer is this one and the platform needs 22.19 or newer`);
if (!existsSync(path.join(repo, "tools", "pi-runtime", "node_modules"))) die("tools/pi-runtime/node_modules is missing; install it with: npm run setup:pi");

run("npm", ["run", "build:web"], repo);

rmSync(stage, { recursive: true, force: true });
mkdirSync(platform, { recursive: true });
for (const p of ["src", "extensions", "skills", "package.json", "package-lock.json", "single-node.env.example", path.join("tools", "single-node.mjs"), path.join("tools", "pi-runtime"), path.join("web", "dist")]) {
  cpSync(path.join(repo, p), path.join(platform, p), { recursive: true });
}
run("npm", ["ci", "--omit=dev"], platform); // in the stage, never in the repo
copyFileSync(process.execPath, path.join(stage, "node.exe"));

run("npx", ["--no-install", "electron-builder", "--win", "nsis"], desktop);

const list = (dir, base = dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? list(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name))]));
const packed = path.join(desktop, "dist", "win-unpacked", "resources", "platform");
const staged = list(platform), have = new Set(list(packed));
const missing = staged.filter((f) => !have.has(f) && !MAY_BE_MISSING.has(path.basename(f)));
console.log(`[dist] files: stage ${staged.length}, package ${have.size}`);
if (missing.length) die(`${missing.length} files of the stage are not in the package:\n${missing.slice(0, 50).join("\n")}${missing.length > 50 ? "\n..." : ""}`);
console.log("[dist] done: desktop/dist/");
