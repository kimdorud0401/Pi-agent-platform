// Collects desktop/stage/linux and desktop/stage/fonts from the RHEL 8 packages of desktop/linux-packages.json (Rocky Linux 8 and EPEL 8; each file must match its sha256). Called by dist.mjs; needs curl, rpm2cpio and cpio.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { LIBS } from "../lib/linux-parts.mjs";

const sh = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed: ${r.error?.message ?? r.stderr}`);
  return r.stdout;
};
const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

/** The names an ELF file asks the loader for. */
export const neededLibs = (file) => [...sh("readelf", ["-d", file], { env: { ...process.env, LC_ALL: "C" } }).matchAll(/\(NEEDED\).*\[(.+)\]/g)].map((m) => m[1]);

/** @param {{ desktop: string, stage: string }} o */
export function stageLinuxParts({ desktop, stage }) {
  const listFile = path.join(desktop, "linux-packages.json"), list = JSON.parse(readFileSync(listFile, "utf8"));
  const cache = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "magenta-cowork-dist");
  const out = path.join(stage, "linux"), fonts = path.join(stage, "fonts");
  mkdirSync(cache, { recursive: true });
  const want = list.map((p) => ({ ...p, file: path.join(cache, `${p.sha256.slice(0, 12)}-${path.posix.basename(p.url)}`) }));
  const get = want.filter((p) => !existsSync(p.file));
  if (get.length) sh("curl", ["-fsSL", "--fail-early", "--retry", "3", ...get.flatMap((p) => ["-o", `${p.file}.part`, p.url])]);
  for (const p of get) {
    if (sha256(`${p.file}.part`) !== p.sha256) { rmSync(`${p.file}.part`); throw new Error(`${p.url} is not the file linux-packages.json names (sha256)`); }
    renameSync(`${p.file}.part`, p.file);
  }
  const root = mkdtempSync(path.join(os.tmpdir(), "cowork-linux-"));
  try {
    for (const p of want) {
      if (sha256(p.file) !== p.sha256) throw new Error(`${p.file} was changed after the download; delete it`);
      sh("sh", ["-c", 'rpm2cpio "$1" | cpio -idm --quiet --no-absolute-filenames', "sh", p.file], { cwd: root });
    }
    const usr = path.join(root, "usr"), bin = path.join(out, "bin");
    for (const d of ["lib", "bin", "libexec", "licenses", path.join("share", "glib-2.0", "schemas"), path.join("share", "mime", "packages")]) mkdirSync(path.join(out, d), { recursive: true });
    for (const n of LIBS) {
      const f = path.join(usr, "lib64", n);
      if (!existsSync(f)) throw new Error(`no package of linux-packages.json has ${n}`);
      copyFileSync(realpathSync(f), path.join(out, "lib", n)); // the file itself under the name the loader asks for
      chmodSync(path.join(out, "lib", n), 0o755);
    }
    for (const n of ["rg", "fd", "xdg-open"]) copyFileSync(path.join(usr, "bin", n), path.join(bin, n));
    // git looks for its parts under /usr unless told otherwise; the PC's own git, earlier on PATH, is not touched by this.
    const git = path.join(out, "git"), links = { recursive: true, verbatimSymlinks: true }; // libexec/git-core links to ../../bin/git: the two keep their distance
    cpSync(path.join(usr, "libexec", "git-core"), path.join(git, "libexec", "git-core"), links);
    cpSync(path.join(usr, "share", "git-core", "templates"), path.join(git, "templates"), links);
    mkdirSync(path.join(git, "bin"));
    for (const n of readdirSync(path.join(usr, "bin")).filter((x) => /^(git|scalar)/.test(x))) cpSync(path.join(usr, "bin", n), path.join(git, "bin", n), links);
    writeFileSync(path.join(bin, "git"), '#!/bin/sh\nd=$(dirname "$(dirname "$(readlink -f "$0")")")/git\nexport GIT_EXEC_PATH="$d/libexec/git-core" GIT_TEMPLATE_DIR="$d/templates"\nexec "$d/bin/git" "$@"\n');
    for (const n of readdirSync(bin)) chmodSync(path.join(bin, n), 0o755);
    const schemas = path.join(usr, "share", "glib-2.0", "schemas");
    for (const n of readdirSync(schemas).filter((x) => x.startsWith("org.gtk.Settings."))) copyFileSync(path.join(schemas, n), path.join(out, "share", "glib-2.0", "schemas", n));
    copyFileSync(path.join(usr, "share", "mime", "packages", "freedesktop.org.xml"), path.join(out, "share", "mime", "packages", "freedesktop.org.xml"));
    copyFileSync(path.join(usr, "bin", "update-mime-database"), path.join(out, "libexec", "update-mime-database"));
    chmodSync(path.join(out, "libexec", "update-mime-database"), 0o755);
    cpSync(path.join(desktop, "linux", "link-libs.sh"), path.join(out, "link-libs.sh"));
    chmodSync(path.join(out, "link-libs.sh"), 0o755);
    cpSync(path.join(usr, "share", "licenses"), path.join(out, "licenses"), { recursive: true, dereference: true });
    copyFileSync(path.join(usr, "share", "doc", "xdg-utils", "LICENSE"), path.join(out, "licenses", "xdg-utils"));
    copyFileSync(listFile, path.join(out, "packages.json")); // which packages the copies came from
    // Korean for the start page, the dialogs and code; the app screen brings its own copy of the same font.
    mkdirSync(fonts, { recursive: true });
    const pretendard = path.join(desktop, "web", "node_modules", "pretendard");
    copyFileSync(path.join(desktop, "web", "public", "licenses", "pretendard.txt"), path.join(out, "licenses", "pretendard.txt"));
    for (const w of ["Regular", "Bold"]) copyFileSync(path.join(pretendard, "dist", "public", "static", `Pretendard-${w}.otf`), path.join(fonts, `Pretendard-${w}.otf`));
    for (const w of ["", "-Bold"]) copyFileSync(path.join(usr, "share", "fonts", "dejavu", `DejaVuSansMono${w}.ttf`), path.join(fonts, `DejaVuSansMono${w}.ttf`));
  } finally { rmSync(root, { recursive: true, force: true }); }
  return Object.fromEntries([...LIBS.map((n) => [n, path.join(out, "lib", n)]), ["rg", path.join(out, "bin", "rg")], ["fd", path.join(out, "bin", "fd")], ["update-mime-database", path.join(out, "libexec", "update-mime-database")], ["git", path.join(out, "git", "bin", "git")], ["git-remote-http", path.join(out, "git", "libexec", "git-core", "git-remote-http")]].map(([n, f]) => [n, neededLibs(f)]));
}
