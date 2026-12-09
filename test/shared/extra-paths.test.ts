import assert from "node:assert/strict";
import { after, test } from "node:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isAllowed } from "../../src/agent-server/path-guard.ts";
import { extraPathsShape, inside, mergeExtraPaths, overlap, overlapsReal, parseExtraRoots, parseRunPathRoots, resolveExtraPaths, scriptRootPath } from "../../src/shared/extra-paths.ts";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "extra-paths-")));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const roots = path.join(tmp, "roots");
const forbidden = path.join(tmp, "forbidden");
fs.mkdirSync(path.join(roots, "a", "sub"), { recursive: true });
fs.mkdirSync(path.join(forbidden, "x"), { recursive: true });
fs.writeFileSync(path.join(roots, "a", "file.txt"), "x");
fs.symlinkSync(path.join(forbidden, "x"), path.join(roots, "link"), "junction");
const abs = (n: string) => path.join(tmp, n);
const real = (p: string) => fs.realpathSync(p);

test("extraPathsShape", () => {
  assert.equal(extraPathsShape([{ path: abs("a") }, { path: abs("b"), write: true }]), null);
  for (const bad of [{}, [{ path: "rel/x" }], [{ path: abs("a"), write: "yes" }], [{ path: abs("a") + path.delimiter + "x" }],
    [{ path: abs("a") + "\0" }], [{ path: abs("x".repeat(1100)) }], Array(9).fill({ path: abs("a") }), [{ path: abs("a"), extra: 1 }]])
    assert.equal(typeof extraPathsShape(bad), "string");
});
test("mergeExtraPaths: 같은 경로는 한 번, 쓰기가 이김", () => {
  assert.deepEqual(mergeExtraPaths([{ path: abs("a") }], [{ path: abs("a"), write: true }, { path: abs("b") }]), [{ path: abs("a"), write: true }, { path: abs("b") }]);
});
test("scriptRootPath: 세 서비스가 같은 기본값, 직접 준 값은 절대 경로만", () => {
  assert.equal(scriptRootPath(undefined, "/nfs"), path.join("/nfs", "agent", "run_script"));
  assert.equal(scriptRootPath("", "/nfs"), path.join("/nfs", "agent", "run_script"));
  assert.equal(scriptRootPath(abs("s"), "/nfs"), abs("s")); // a missing folder is fine: it lives on the agent server hosts
  assert.throws(() => scriptRootPath("rel/dir", "/nfs"), /^Error: SCRIPT_ROOT: "rel\/dir" is not an absolute path$/);
});
test("overlapsReal: 안, 같음, 감쌈은 겹침이고 링크는 실제 경로로, 없는 경로도 비교", async () => {
  const s = path.join(forbidden, "x");
  for (const p of [s, path.join(s, "deep", "missing"), forbidden, path.join(roots, "link"), path.join(roots, "link", "sub")]) assert.equal(await overlapsReal(p, s), true, p);
  for (const p of [path.join(roots, "a"), path.join(forbidden, "xy"), abs("none")]) assert.equal(await overlapsReal(p, s), false, p);
});
test("parseExtraRoots", () => {
  assert.deepEqual(parseExtraRoots(undefined, [forbidden]), []);
  assert.deepEqual(parseExtraRoots(roots, [forbidden]), [roots]);
  assert.throws(() => parseExtraRoots("rel", [forbidden]));
  assert.throws(() => parseExtraRoots(path.join(forbidden, "x"), [forbidden])); // inside
  assert.throws(() => parseExtraRoots(tmp, [forbidden])); // contains
});
test("parseRunPathRoots: the private folders as EXTRA_PATH_ROOTS, and never overlapping a writable range in either direction", () => {
  const run = path.join(roots, "a"), msg = /^Error: RUN_PATH_ROOTS: ".*" overlaps EXTRA_PATH_ROOTS, LIBRARY_ROOTS or SCRIPT_ROOT$/;
  assert.deepEqual(parseRunPathRoots(undefined, [forbidden], [roots]), []); // empty: off, nothing to compare
  assert.deepEqual(parseRunPathRoots(run, [forbidden], [abs("other")]), [run]);
  assert.throws(() => parseRunPathRoots(run, [forbidden], [roots]), msg); // inside a writable range
  assert.throws(() => parseRunPathRoots(roots, [forbidden], [path.join(roots, "a", "sub")]), msg); // contains one
  assert.throws(() => parseRunPathRoots(run, [forbidden], [run]), msg); // the same folder
  assert.throws(() => parseRunPathRoots(path.join(roots, "link"), [forbidden], [])); // a link into a private folder, by its real path
  assert.throws(() => parseRunPathRoots(path.join(forbidden, "x"), [forbidden], []), /^Error: RUN_PATH_ROOTS:/);
});
test("resolveExtraPaths", async () => {
  assert.deepEqual(await resolveExtraPaths([{ path: path.join(roots, "a", "sub"), write: true }], [roots], [forbidden]), [{ path: real(path.join(roots, "a", "sub")), write: true }]);
  const is422 = (e: any) => e.statusCode === 422;
  await assert.rejects(resolveExtraPaths([{ path: path.join(roots, "a") }], [], [forbidden]), is422); // feature off
  await assert.rejects(resolveExtraPaths([{ path: path.join(roots, "missing") }], [roots], [forbidden]), is422);
  await assert.rejects(resolveExtraPaths([{ path: path.join(roots, "a", "file.txt") }], [roots], [forbidden]), is422); // a file
  fs.mkdirSync(abs("elsewhere"), { recursive: true });
  await assert.rejects(resolveExtraPaths([{ path: abs("elsewhere") }], [roots], [forbidden]), is422); // outside the roots (and clear of forbidden)
  await assert.rejects(resolveExtraPaths([{ path: path.join(roots, "a", "..", "..", "forbidden") }], [roots], [forbidden]), is422);
  await assert.rejects(resolveExtraPaths([{ path: path.join(roots, "link") }], [roots], [forbidden]), is422); // junction into forbidden
});

test("resolveExtraPaths anyRoot: no roots needed, everything but the root rule stays", async () => {
  const is422 = (e: any) => e.statusCode === 422;
  fs.mkdirSync(abs("elsewhere"), { recursive: true });
  assert.deepEqual(await resolveExtraPaths([{ path: abs("elsewhere") }], [], [forbidden], true), [{ path: real(abs("elsewhere")) }]);
  await assert.rejects(resolveExtraPaths([{ path: path.join(roots, "missing") }], [], [forbidden], true), is422);
  await assert.rejects(resolveExtraPaths([{ path: path.join(roots, "a", "file.txt") }], [], [forbidden], true), is422);
  await assert.rejects(resolveExtraPaths([{ path: path.join(roots, "a", "..", "..", "forbidden") }], [], [forbidden], true), is422);
});

test("resolveExtraPaths: boundaries", async () => {
  const is422 = (e: any) => e.statusCode === 422;
  fs.mkdirSync(path.join(roots, "ab"), { recursive: true });
  await assert.rejects(resolveExtraPaths([{ path: path.join(roots, "ab") }], [path.join(roots, "a")], [forbidden]), is422); // prefix confusion
  await assert.rejects(resolveExtraPaths([{ path: tmp }], [tmp], [forbidden]), is422); // contains a forbidden path
  // missing and existing outside paths give the same message
  const msg = async (p: string) => (await resolveExtraPaths([{ path: p }], [roots], [forbidden]).catch((e) => e.message)).replace(p, "");
  assert.equal(await msg(tmp), await msg(path.join(tmp, "nope")));
  if (process.platform === "win32") {
    const up = (p: string) => p.toUpperCase();
    assert.equal(mergeExtraPaths([{ path: abs("a") }], [{ path: up(abs("a")), write: true }]).length, 1);
    assert.equal((await resolveExtraPaths([{ path: up(path.join(roots, "a")) }], [roots], [forbidden])).length, 1);
  }
});

test("win32: forbidden path in 8.3 short form still overlaps", async () => {
  if (process.platform !== "win32") return;
  const short = spawnSync("cmd", ["/d", "/s", "/c", `"for %I in (\"${forbidden}\") do @echo %~sI"`], { windowsVerbatimArguments: true }).stdout.toString().trim();
  if (short.toLowerCase() === forbidden.toLowerCase()) return; // volume has no 8.3 names, nothing to compare
  await assert.rejects(resolveExtraPaths([{ path: path.join(forbidden, "x") }], [tmp], [short]), (e: any) => e.statusCode === 422);
  assert.throws(() => parseExtraRoots(path.join(forbidden, "x"), [short]));
});

// A legal folder name that contains the OS list separator (";" on win32, ":" on POSIX).
const sepDir = path.join(roots, `x${path.delimiter}y`);
const mkSepDir = () => { fs.mkdirSync(path.join(sepDir, "inner"), { recursive: true }); };

test("resolveExtraPaths: real path containing the list separator is rejected", async () => {
  const is422 = (e: any) => e.statusCode === 422;
  mkSepDir();
  await assert.rejects(resolveExtraPaths([{ path: sepDir }], [roots], [forbidden]), is422);
  await assert.rejects(resolveExtraPaths([{ path: path.join(sepDir, "inner") }], [roots], [forbidden]), is422);
  const link = path.join(roots, "seplink");
  fs.symlinkSync(sepDir, link, "junction");
  await assert.rejects(resolveExtraPaths([{ path: link }], [roots], [forbidden]), is422);
});
test("resolveExtraPaths: 실제 경로에 줄바꿈 같은 제어 문자가 있으면 거절 (win32는 그런 이름을 못 만든다)", { skip: process.platform === "win32" }, async () => {
  const nl = path.join(roots, "a\nb");
  fs.mkdirSync(nl);
  const link = path.join(roots, "nllink");
  fs.symlinkSync(nl, link);
  const sameMsg = (e: any) => e.statusCode === 422 && /is not an existing directory inside an allowed root/.test(e.message);
  await assert.rejects(resolveExtraPaths([{ path: nl }], [roots], [forbidden]), sameMsg);
  await assert.rejects(resolveExtraPaths([{ path: link }], [roots], [forbidden]), sameMsg);
});
test("resolveExtraPaths: shape is checked first (relative path, no server path in the message)", async () => {
  await assert.rejects(resolveExtraPaths([{ path: "." }], [roots], [forbidden]), (e: any) => e.statusCode === 422 && /^extra paths: /.test(e.message) && !e.message.includes(tmp));
  await assert.rejects(resolveExtraPaths([{ path: "rel/x" }], [roots], [forbidden]), (e: any) => e.statusCode === 422);
});
test("parseExtraRoots: a root whose real path contains the separator (symlink) is rejected", () => {
  mkSepDir();
  const link = path.join(tmp, "rootlink");
  fs.symlinkSync(sepDir, link, "junction");
  assert.throws(() => parseExtraRoots(link, [forbidden]), /rootlink/);
});

test("parseExtraRoots: the error names the variable it was given (default EXTRA_PATH_ROOTS)", () => {
  assert.throws(() => parseExtraRoots("rel", [forbidden]), /^Error: EXTRA_PATH_ROOTS: /);
  assert.throws(() => parseExtraRoots("rel", [forbidden], "LIBRARY_ROOTS"), /^Error: LIBRARY_ROOTS: /);
  assert.throws(() => parseExtraRoots(path.join(forbidden, "x"), [forbidden], "LIBRARY_ROOTS"), /^Error: LIBRARY_ROOTS: .*private/);
});

test("inside: a name that starts with .. is a child; the path guard's own copy (Pi loads it, so it cannot import this one) answers the same", () => {
  const r = path.join(roots, "a");
  for (const [child, want] of [[r, true], [path.join(r, "sub"), true], [path.join(r, "..logs"), true], [path.join(r, "..", "..a"), false], [roots, false], [r + "b", false], [forbidden, false]] as const) {
    assert.equal(inside(child, r), want, child);
    assert.equal(isAllowed(child, tmp, [r]), want, "guard: " + child);
  }
  assert.equal(overlap(roots, r), true);
  assert.equal(overlap(r, forbidden), false);
});
