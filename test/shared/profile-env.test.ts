import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import * as desktopForm from "../../desktop/web/src/admin/profile-env-form.ts";
import { decodeSecrets, encodeSecrets, ENV_DENY, ENV_DENY_PREFIX, ENV_NAME_RESERVED, ENV_NAME_RULE, envNameError, envShape, pathDirsShape, SECRETS_MAX } from "../../src/shared/profile-env.ts";
import { validateProfile } from "../../src/shared/profile.ts";
import * as webForm from "../../web/src/admin/profile-env-form.ts";

const abs = (...p: string[]) => path.resolve(path.sep, ...p);

test("name rule: uppercase letters, digits and _, not starting with a digit, 64 characters at most", () => {
  for (const ok of ["GH_TOKEN", "HTTP_PROXY", "_X", "A1", "A".repeat(64), "NODE_EXTRA_CA_CERTS", "PATHX", "HOMEDIR"]) assert.equal(envNameError(ok), null, ok);
  for (const bad of ["", "1A", "gh_token", "Path", "A-B", "A B", "A=B", "A".repeat(65), "__proto__", "É"]) assert.equal(envNameError(bad), ENV_NAME_RULE, bad);
  assert.equal(envNameError(3), ENV_NAME_RULE);
});

test("deny list: server names, prefixes, shell and runtime-client names", () => {
  const denied = ["PATH", "HOME", "NO_PROXY", "NODE_OPTIONS", "NODE_PATH", "SYSTEMROOT", "USERPROFILE", "TEMP", "TMP",
    "PI_OFFLINE", "PI_ANYTHING", "AGENT_ALLOWED_ROOTS", "AGENT_X", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES",
    "BASH_ENV", "ENV", "SHELLOPTS", "BASHOPTS", "PS4", "COMSPEC", "PROGRAMFILES",
    "DOCKER_HOST", "CONTAINER_HOST", "CONTAINERS_CONF", "XDG_RUNTIME_DIR", "REGISTRY_AUTH_FILE",
    "PODMAN_CONNECTIONS_CONF", "BUILDAH_ISOLATION", "TMPDIR", "SSL_CERT_FILE", "SSL_CERT_DIR", "SSH_AUTH_SOCK"];
  for (const n of denied) assert.equal(envNameError(n), ENV_NAME_RESERVED, n);
  for (const n of ["HTTP_PROXY", "HTTPS_PROXY", "TMPDIRX", "SSL_CERT"]) assert.equal(envNameError(n), null, n); // the design's own example stays allowed
});

// The screens never import src/: their copy of the reserved names must not drift from the gateway's.
test("deny list: both screen copies hold exactly the gateway's names, and the two screen files are the same bytes", () => {
  for (const f of [webForm, desktopForm]) assert.deepEqual([f.ENV_DENY, f.ENV_DENY_PREFIX], [ENV_DENY, ENV_DENY_PREFIX]);
  const file = (p: string) => readFileSync(path.resolve(import.meta.dirname, "../..", p));
  assert.ok(file("web/src/admin/profile-env-form.ts").equals(file("desktop/web/src/admin/profile-env-form.ts")));
});

test("envShape: object, 20 at most, values of 4096 characters without line breaks or NUL", () => {
  assert.equal(envShape({}), null);
  assert.equal(envShape({ A: "x", B: "" }), null);
  assert.match(envShape([])!, /object/);
  assert.match(envShape(null)!, /object/);
  assert.match(envShape(Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`V${i}`, "x"])))!, /at most 20/);
  assert.equal(envShape({ A: "x".repeat(4096) }), null);
  for (const v of ["x".repeat(4097), "a\nb", "a\rb", "a\0b", 1, null]) assert.match(envShape({ A: v })!, /value of A/, String(v).slice(0, 10));
  assert.match(envShape({ PATH: "x" })!, /"PATH" is reserved/);
});

test("pathDirsShape: absolute, no separator or control character, no repeat, 10 at most", () => {
  assert.equal(pathDirsShape([]), null);
  assert.equal(pathDirsShape([abs("opt", "tools", "bin"), abs("opt", "b")]), null);
  assert.match(pathDirsShape("x")!, /array/);
  assert.match(pathDirsShape(Array.from({ length: 11 }, (_, i) => abs(`d${i}`)))!, /at most 10/);
  assert.match(pathDirsShape([abs("a"), abs("a")])!, /repeat/);
  for (const bad of ["rel/x", abs(`a${path.delimiter}b`), abs("a\nb"), abs("a\0b"), abs("x".repeat(1100)), 3]) assert.match(pathDirsShape([bad])!, /items must be/, String(bad).slice(0, 20));
});

test("secrets header: round trip; over the cap or not a valid set gives null; decode never throws", () => {
  const s = { GH_TOKEN: "ghp_made-up-value", OTHER: "한글 값" };
  assert.deepEqual(decodeSecrets(encodeSecrets(s)!), s);
  assert.equal(encodeSecrets({ A: "x".repeat(SECRETS_MAX) }), null);
  for (const bad of ["%%%", Buffer.from("[1]").toString("base64"), Buffer.from('{"PATH":"x"}').toString("base64"), Buffer.from('{"A":"a\\nb"}').toString("base64"), ""]) assert.equal(decodeSecrets(bad), null, bad);
});

test("validateProfile: env and pathDirs default to empty; a hand-edited profile that breaks the rules is a read error", () => {
  const base = { agent: "pi", runtimeVersion: "1", model: "m/x" };
  const p = validateProfile("p1", base, "/d");
  assert.deepEqual([p.env, p.pathDirs], [{}, []]);
  const q = validateProfile("p1", { ...base, env: { HTTP_PROXY: "http://proxy:3128" }, pathDirs: [abs("opt", "bin")] }, "/d");
  assert.deepEqual([q.env, q.pathDirs], [{ HTTP_PROXY: "http://proxy:3128" }, [abs("opt", "bin")]]);
  const err = (raw: object, re: RegExp) => assert.throws(() => validateProfile("p1", { ...base, ...raw }, "/d"), (e: any) => e.statusCode === 422 && re.test(e.message));
  err({ env: { LD_PRELOAD: "/x.so" } }, /^profile "p1": env name "LD_PRELOAD" is reserved/);
  err({ env: { A: "a\nb" } }, /^profile "p1": env value of A/);
  err({ env: "A=1" }, /^profile "p1": env must be an object/);
  err({ pathDirs: ["bin"] }, /^profile "p1": pathDirs items must be absolute/);
});
