import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
// @ts-expect-error a plain JS module without type declarations
import { BASE_LIBS, bundledEnv, LIBS, missingLibs } from "../../desktop/lib/linux-parts.mjs";

const desktop = path.resolve(import.meta.dirname, "../../desktop");
const LINUX = process.platform === "linux";

test("missingLibs: 넣은 것, 모든 RHEL 8에 있는 것, Electron이 가져온 것 밖의 라이브러리만", () => {
  assert.deepEqual(missingLibs({ app: ["libgtk-3.so.0", "libc.so.6", "libffmpeg.so", "libnew.so.1"], rg: ["libc.so.6"] }, ["libffmpeg.so"]), ["app: libnew.so.1"]);
});

test("넣는 라이브러리 이름은 겹치지 않고 기본 라이브러리와도 겹치지 않음", () => {
  assert.equal(new Set(LIBS).size, LIBS.length);
  assert.deepEqual(LIBS.filter((l: string) => BASE_LIBS.has(l)), []);
});

test("bundledEnv: 넣은 도구는 PATH 맨 뒤, GTK 자료 폴더는 채워졌을 때만 XDG_DATA_DIRS 맨 뒤", () => {
  const all = () => true, resourcesPath = "/opt/x/resources";
  const bin = path.join(resourcesPath, "linux", "bin"), share = path.join(resourcesPath, "linux", "share");
  assert.deepEqual(bundledEnv({ env: { PATH: "/usr/bin" }, resourcesPath, exists: all }), { PATH: `/usr/bin:${bin}`, XDG_DATA_DIRS: `/usr/local/share:/usr/share:${share}` });
  assert.deepEqual(bundledEnv({ env: {}, resourcesPath, exists: (f: string) => f === bin }), { PATH: `/usr/local/bin:/usr/bin:/bin:${bin}` });
  assert.equal(bundledEnv({ env: { PATH: "/a", XDG_DATA_DIRS: "/mine" }, resourcesPath, exists: all }).XDG_DATA_DIRS, `/mine:${share}`);
  assert.deepEqual(bundledEnv({ env: { PATH: "/a" }, resourcesPath, exists: () => false }), {});
});

test("linux-packages.json: 모두 https의 .rpm이고 sha256이 있음", () => {
  const list = JSON.parse(readFileSync(path.join(desktop, "linux-packages.json"), "utf8")) as { url: string; sha256: string }[];
  assert.ok(list.length > 0);
  for (const p of list) { assert.match(p.url, /^https:\/\/[^?#]+\.rpm$/); assert.match(p.sha256, /^[0-9a-f]{64}$/); }
});

// A fake app folder with the fake ldconfig first on PATH.
function linked(system: string[], run: (o: { app: string; link: (...args: string[]) => void; links: () => string[] }) => void) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "link-libs-"));
  try {
    const app = path.join(dir, "MAGENTA Cowork"), linux = path.join(app, "resources", "linux"), bin = path.join(dir, "bin");
    for (const d of [path.join(linux, "lib"), path.join(linux, "libexec"), path.join(linux, "share", "glib-2.0", "schemas"), path.join(linux, "share", "mime", "packages"), bin]) mkdirSync(d, { recursive: true });
    for (const n of ["libnss3.so", "libnspr4.so", "libfreebl3.so", "libgtk-3.so.0", "libXss.so.1"]) writeFileSync(path.join(linux, "lib", n), n);
    copyFileSync(path.join(desktop, "linux", "link-libs.sh"), path.join(linux, "link-libs.sh"));
    writeFileSync(path.join(app, "libffmpeg.so"), "");
    const script = (name: string, body: string) => { writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(path.join(bin, name), 0o755); };
    script("ldconfig", `cat <<'X'\n1 libs found\n${system.map((n) => `\t${n} (libc6,x86-64) => /lib64/${n}`).join("\n")}\n\tlibXss.so.1 (libc6) => /lib/libXss.so.1\nX`);
    script("glib-compile-schemas", 'touch "$1/gschemas.compiled"');
    writeFileSync(path.join(linux, "libexec", "update-mime-database"), '#!/bin/sh\nmkdir -p "$1/image"; touch "$1/mime.cache"\n', { mode: 0o755 });
    run({
      app,
      link: (...args) => { const r = spawnSync("sh", [path.join(linux, "link-libs.sh"), ...args], { env: { PATH: `${bin}:/usr/bin:/bin` }, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); },
      links: () => readdirSync(app, { withFileTypes: true }).filter((e) => e.isSymbolicLink()).map((e) => e.name).sort(),
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const NSS = ["libnss3.so", "libnssutil3.so", "libsmime3.so", "libssl3.so", "libsoftokn3.so", "libnspr4.so", "libplc4.so", "libplds4.so"];

test("link-libs.sh: PC에 없는 것만 잇고(32비트는 없는 것), 다시 돌리면 맞춰 바꾸고, --remove는 이은 것만 지움", { skip: !LINUX }, () => {
  linked([...NSS, "libgtk-3.so.0"], ({ app, link, links }) => {
    link();
    assert.deepEqual(links(), ["libXss.so.1"]);
    assert.equal(readlinkSync(path.join(app, "libXss.so.1")), "resources/linux/lib/libXss.so.1");
    assert.equal(readFileSync(path.join(app, "libXss.so.1"), "utf8"), "libXss.so.1");
    assert.deepEqual(readdirSync(path.join(app, "resources", "linux", "share", "mime")), ["packages"]);
    link();
    assert.deepEqual(links(), ["libXss.so.1"]);
    link("--remove");
    assert.deepEqual(links(), []);
    assert.ok(existsSync(path.join(app, "libffmpeg.so")));
  });
});

test("link-libs.sh: NSS는 하나라도 없으면 모두 넣은 것으로, GTK가 없으면 설정 스키마와 MIME 자료도", { skip: !LINUX }, () => {
  linked(["libnspr4.so"], ({ app, link, links }) => {
    link();
    assert.deepEqual(links(), ["libXss.so.1", "libfreebl3.so", "libgtk-3.so.0", "libnspr4.so", "libnss3.so"]);
    const share = path.join(app, "resources", "linux", "share");
    assert.ok(existsSync(path.join(share, "glib-2.0", "schemas", "gschemas.compiled")));
    assert.deepEqual(readdirSync(path.join(share, "mime")).sort(), ["image", "mime.cache", "packages"]);
    link("--remove");
    assert.equal(existsSync(path.join(share, "glib-2.0", "schemas", "gschemas.compiled")), false);
    assert.deepEqual(readdirSync(path.join(share, "mime")), ["packages"]);
  });
});
