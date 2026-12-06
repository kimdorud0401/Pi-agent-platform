// A tiny npm registry on 127.0.0.1 for the Pi version tests: a fake @earendil-works/pi-coding-agent and one dependency, with real integrity values.
import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";

const PKG = "@earendil-works/pi-coding-agent";

/** A .tgz with each file under package/, as npm packs it. */
export function tgz(files: Record<string, string>): Buffer {
  const parts: Buffer[] = [];
  for (const [name, body] of Object.entries(files)) {
    const data = Buffer.from(body), h = Buffer.alloc(512);
    h.write(`package/${name}`, 0);
    h.write("0000644\0", 100); h.write("0000000\0", 108); h.write("0000000\0", 116);
    h.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124);
    h.write("00000000000\0", 136);
    h.write("        ", 148);
    h.write("0", 156);
    h.write("ustar\0", 257); h.write("00", 263);
    h.write(`${h.reduce((s, b) => s + b, 0).toString(8).padStart(6, "0")}\0 `, 148);
    parts.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  return gzipSync(Buffer.concat([...parts, Buffer.alloc(1024)]));
}

export type Fake = { url: string; requests: { path: string; auth?: string }[]; close: () => Promise<void>; /** Adds a good Pi version whose dependencies are `dependencies` (not listed in the first packument, so tests that count versions are unaffected until it is called). */ addPi: (version: string, dependencies: Record<string, string>) => void };

/**
 * Versions: 1.4.0, 1.5.2, 1.6.1, 1.8.0 and 1.7.0-beta.1 are good; 1.6.2 has a wrong integrity value; 1.6.3's tarball is missing (404);
 * 1.6.4's tarball never answers. Every version has install scripts that would write `scriptMarker`.
 */
export async function fakeRegistry(scriptMarker: string): Promise<Fake> {
  const requests: Fake["requests"] = [];
  const tarballs = new Map<string, Buffer>();
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(req.url ?? "");
    requests.push({ path: p, auth: req.headers.authorization });
    const json = (j: unknown) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(j)); };
    if (p === `/${PKG}`) return json(packument);
    if (p === "/fake-dep") return json(depPackument);
    if (p.endsWith("1.6.3.tgz")) { res.statusCode = 404; return res.end("{}"); }
    if (p.endsWith("1.6.4.tgz")) return; // hangs until the test ends
    const t = tarballs.get(p);
    if (t) return res.end(t);
    res.statusCode = 404; res.end("{}");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const script = `node -e "require('fs').writeFileSync('${scriptMarker.replaceAll("\\", "/")}', '')"`;
  const scripts = { preinstall: script, install: script, postinstall: script };
  const publish = (name: string, version: string, extra: object, files: Record<string, string>, badIntegrity = false) => {
    const manifest = { name, version, ...extra };
    const t = tgz({ "package.json": JSON.stringify(manifest), ...files });
    const at = `/${name}/-/${name.split("/").pop()}-${version}.tgz`;
    tarballs.set(at, t);
    const sum = (alg: string, enc: "base64" | "hex") => createHash(alg).update(badIntegrity ? Buffer.from("other") : t).digest(enc);
    return [version, { ...manifest, hasInstallScript: true, dist: { tarball: `${url.slice(0, -1)}${at}`, integrity: `sha512-${sum("sha512", "base64")}`, shasum: sum("sha1", "hex") } }];
  };
  const depPackument = { name: "fake-dep", "dist-tags": { latest: "1.0.0" }, versions: Object.fromEntries([publish("fake-dep", "1.0.0", { scripts }, { "index.js": "module.exports = 1;\n" })]) };
  const pi = (v: string, bad = false) => publish(PKG, v, { scripts, dependencies: { "fake-dep": "1.0.0" } }, { "dist/bundle/cli.js": `console.log(${JSON.stringify(v)});\n` }, bad);
  const packument = { name: PKG, "dist-tags": { latest: "1.8.0" }, versions: Object.fromEntries([...["1.4.0", "1.5.2", "1.6.1", "1.6.3", "1.6.4", "1.7.0-beta.1", "1.8.0"].map((v) => pi(v)), pi("1.6.2", true)]) };
  const addPi = (version: string, dependencies: Record<string, string>) => { const [v, doc] = publish(PKG, version, { scripts, dependencies }, { "dist/bundle/cli.js": `console.log(${JSON.stringify(version)});
` }); (packument.versions as Record<string, unknown>)[v as string] = doc; };
  return { url, requests, addPi, close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}
