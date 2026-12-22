// What the Linux package brings so that a PC without a package repository can install it: libraries, git, rg, fd, xdg-open and fonts (scripts/linux-parts.mjs collects them, linux/link-libs.sh uses them).
import path from "node:path";

/** Libraries (by the name the loader asks for) a RHEL 8 without a desktop lacks. They come from the packages of linux-packages.json. */
export const LIBS = ("libasound.so.2 libatk-bridge-2.0.so.0 libatspi.so.0 libatk-1.0.so.0 libavahi-client.so.3 libavahi-common.so.3 libcairo.so.2 libcairo-gobject.so.2 libcups.so.2 libfontconfig.so.1 libfreetype.so.6 libfribidi.so.0 "
  + "libgdk_pixbuf-2.0.so.0 libgraphite2.so.3 libgdk-3.so.0 libgtk-3.so.0 libharfbuzz.so.0 libX11.so.6 libX11-xcb.so.1 libXss.so.1 libXau.so.6 libXcomposite.so.1 libXcursor.so.1 libXdamage.so.1 libXext.so.6 libXfixes.so.3 libXi.so.6 "
  + "libXinerama.so.1 libXrandr.so.2 libXrender.so.1 libXtst.so.6 libdatrie.so.1 libdrm.so.2 libepoxy.so.0 libnotify.so.4 libpng16.so.16 libsecret-1.so.0 libthai.so.0 libwayland-client.so.0 libwayland-cursor.so.0 libwayland-egl.so.1 "
  + "libwayland-server.so.0 libxcb-randr.so.0 libxcb-render.so.0 libxcb-shm.so.0 libxcb.so.1 libxkbcommon.so.0 libgbm.so.1 libnspr4.so libplc4.so libplds4.so libnss3.so libsmime3.so libssl3.so libsoftokn3.so libfreebl3.so libfreeblpriv3.so "
  + "libnssutil3.so libpango-1.0.so.0 libpangocairo-1.0.so.0 libpangoft2-1.0.so.0 libpixman-1.so.0").split(" ");

/** Libraries of packages every RHEL 8 has (dnf and systemd need them): not shipped. */
export const BASE_LIBS = new Set(("ld-linux-x86-64.so.2 libc.so.6 libdl.so.2 libm.so.6 libpthread.so.0 libresolv.so.2 librt.so.1 libgcc_s.so.1 libcrypt.so.1 libz.so.1 libbz2.so.1 liblzma.so.5 libexpat.so.1 libffi.so.6 libpcre.so.1 libpcre2-8.so.0 libuuid.so.1 "
  + "libblkid.so.1 libmount.so.1 libselinux.so.1 libaudit.so.1 libgio-2.0.so.0 libglib-2.0.so.0 libgmodule-2.0.so.0 libgobject-2.0.so.0 libgthread-2.0.so.0 libdbus-1.so.3 libudev.so.1 libsystemd.so.0 libsqlite3.so.0 libxml2.so.2 libgcrypt.so.20 libgpg-error.so.0 "
  + "libgnutls.so.30 libgmp.so.10 libcrypto.so.1.1 libssl.so.1.1 libcurl.so.4 libgssapi_krb5.so.2 libkrb5.so.3 libk5crypto.so.3 libcom_err.so.2").split(" "));

/**
 * What `needed` (file -> the libraries its ELF header names) asks for that neither the package nor every RHEL 8 has.
 * @param {Record<string, string[]>} needed
 * @param {string[]} [own] libraries beside the app that Electron ships
 */
export const missingLibs = (needed, own = []) => {
  const have = new Set([...LIBS, ...BASE_LIBS, ...own]);
  return Object.entries(needed).flatMap(([file, libs]) => libs.filter((l) => !have.has(l)).map((l) => `${file}: ${l}`));
};

/**
 * The environment additions of the installed Linux app: its rg, fd, git and xdg-open last on PATH (the PC's own win), and the data folder (settings schema, MIME types) link-libs.sh filled when the PC has no GTK.
 * @param {{ env: NodeJS.ProcessEnv, resourcesPath: string, exists: (file: string) => boolean }} o
 * @returns {Record<string, string>}
 */
export function bundledEnv({ env, resourcesPath, exists }) {
  const dir = path.join(resourcesPath, "linux"), bin = path.join(dir, "bin"), share = path.join(dir, "share");
  if (!exists(bin)) return {};
  return {
    PATH: [env.PATH || "/usr/local/bin:/usr/bin:/bin", bin].join(":"),
    ...(exists(path.join(share, "mime", "mime.cache")) ? { XDG_DATA_DIRS: [env.XDG_DATA_DIRS || "/usr/local/share:/usr/share", share].join(":") } : {}),
  };
}
