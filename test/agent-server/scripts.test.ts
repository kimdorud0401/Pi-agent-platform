import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { bundleNames, listBundle, MAX_README, scriptBlock, scriptHandle, scriptRootFrom } from "../../src/agent-server/scripts.ts";
import type { ScriptSession } from "../../src/agent-server/scripts.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

// A root (with a space, as cmd.exe quoting must survive it) holding bundle b1, an unassigned b2, and a session folder.
function setup() {
  const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), "scripts test-")));
  dirs.push(base);
  const root = path.join(base, "root"), b1 = path.join(root, "b1"), sessionDir = path.join(base, "session");
  for (const d of [path.join(b1, "lib"), path.join(root, "b2"), sessionDir]) mkdirSync(d, { recursive: true });
  const marker = path.join(base, "ran");
  const touch = `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "x");`;
  writeFileSync(path.join(b1, "echo.mjs"), `console.log(JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), env: process.env }));`);
  writeFileSync(path.join(b1, "fail.js"), `console.log("partial"); console.error("boom"); process.exit(3);`);
  // 90003 bytes of 3-byte characters: the last 64 KB start 2 bytes into a character.
  writeFileSync(path.join(b1, "big.mjs"), `process.stdout.write("가".repeat(30000) + "END");`);
  writeFileSync(path.join(b1, "slow.mjs"), `setTimeout(() => console.log("slow done"), 400);`);
  writeFileSync(path.join(b1, "tree.mjs"), `import { spawn } from "node:child_process"; import { writeFileSync } from "node:fs";
const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }); writeFileSync("child.pid", String(c.pid)); setInterval(() => {}, 1000);`);
  writeFileSync(path.join(b1, "notes.txt"), "not runnable");
  writeFileSync(path.join(b1, "README.md"), "사용법\n" + "x".repeat(5000));
  writeFileSync(path.join(b1, "lib", "x.mjs"), touch);
  writeFileSync(path.join(root, "b2", "x.mjs"), touch);
  if (process.platform === "win32") writeFileSync(path.join(b1, "hello.bat"), "@echo off\r\necho BAT %1 %2\r\n");
  const logs: string[] = [];
  const sess = (over: Partial<ScriptSession> = {}): ScriptSession => ({ root, bundles: ["b1", "gone"], profile: "p", sessionId: "s1", sessionDir, timeoutSec: 30, running: new Set(), log: (l) => logs.push(l), ...over });
  return { base, root, b1, sessionDir, marker, logs, sess };
}
const sig = () => new AbortController().signal;
const jsonOut = (text: string) => JSON.parse(text.split("출력:\n")[1]!);

test("scripts: 묶음 목록은 폴더 이름만, 파일 목록은 바로 아래의 실행 가능한 파일만, README는 4000자까지", async () => {
  const { root } = setup();
  mkdirSync(path.join(root, "bad name"));
  writeFileSync(path.join(root, "file.sh"), "");
  assert.deepEqual(await bundleNames(root), ["b1", "b2"]);
  assert.deepEqual(await bundleNames(path.join(root, "missing")), []);
  const b = (await listBundle(root, "b1"))!;
  const want = ["big.mjs", "echo.mjs", "fail.js", ...(process.platform === "win32" ? ["hello.bat"] : []), "slow.mjs", "tree.mjs"];
  assert.deepEqual(b.files.map((f) => f.name), want);
  assert.equal(b.readme.length, MAX_README);
  assert.ok(b.readme.startsWith("사용법\n"));
  assert.equal(await listBundle(root, "missing"), null);
  assert.equal(await listBundle(root, ".."), null);
});

test("scripts: 배정 안 된 묶음, 목록 밖 파일, 하위 폴더, .., README.md, 모르는 확장자는 거절하고 아무것도 실행하지 않는다", async () => {
  const { sess, marker } = setup();
  const h = scriptHandle(sess());
  for (const [a, msg] of [
    [{ bundle: "b2", file: "x.mjs" }, /unknown script bundle/], [{ bundle: "gone", file: "x.mjs" }, /unknown script bundle/], [{ bundle: 5, file: "x.mjs" }, /unknown script bundle/],
    [{ bundle: "b1", file: "lib/x.mjs" }, /unknown script$/], [{ bundle: "b1", file: "lib\\x.mjs" }, /unknown script$/], [{ bundle: "b1", file: "../b2/x.mjs" }, /unknown script$/],
    [{ bundle: "b1", file: "README.md" }, /unknown script$/], [{ bundle: "b1", file: "notes.txt" }, /unknown script$/], [{ bundle: "b1" }, /unknown script$/],
  ] as const) await assert.rejects(h(a as any, sig()), msg, JSON.stringify(a));
  assert.equal(existsSync(marker), false);
});

test("scripts: 묶음 밖으로 나가는 링크는 목록에 없고 실행을 거절한다", async (t) => {
  const { root, b1, sess, marker } = setup();
  try { symlinkSync(path.join(root, "b2", "x.mjs"), path.join(b1, "out.mjs"), "file"); } catch { return t.skip("file symlinks need a privilege here"); }
  assert.ok(!(await listBundle(root, "b1"))!.files.some((f) => f.name === "out.mjs"));
  await assert.rejects(scriptHandle(sess())({ bundle: "b1", file: "out.mjs" }, sig()), /unknown script$/);
  assert.equal(existsSync(marker), false);
  // A link inside the bundle runs with the runner of its listed name, not of its target's extension.
  writeFileSync(path.join(b1, "code.txt"), `console.log("BY-NAME")`);
  symlinkSync(path.join(b1, "code.txt"), path.join(b1, "in.mjs"), "file");
  assert.match(await scriptHandle(sess())({ bundle: "b1", file: "in.mjs" }, sig()), /BY-NAME/);
});

test("scripts: 인자는 셸 없이 그대로, 작업 폴더는 세션 폴더, 서버 환경은 물려주지 않는다", async () => {
  const { sess, sessionDir } = setup();
  process.env.SCRIPT_TEST_SECRET = "s3cret";
  const oldToken = process.env.INTERNAL_TOKEN;
  process.env.INTERNAL_TOKEN = "tok";
  try {
    const args = ["a b", "$(whoami)", "|", "'q'", "\"dq\"", "%PATH%"];
    const out = jsonOut(await scriptHandle(sess({ lot: "L1" }))({ bundle: "b1", file: "echo.mjs", args }, sig()));
    assert.deepEqual(out.argv, args);
    assert.equal(realpathSync.native(out.cwd), sessionDir);
    assert.equal(out.env.SCRIPT_TEST_SECRET, undefined);
    assert.deepEqual([out.env.AGENT_PROFILE, out.env.AGENT_SESSION_DIR, out.env.AGENT_LOT], ["p", sessionDir, "L1"]);
    assert.equal(out.env.INTERNAL_TOKEN, undefined);
    // On Windows Node (libuv) always copies these logon basics from the server process; nothing else may come from the server.
    const extra = Object.keys(out.env).filter((k) => !/^(PATH|PATHEXT|SystemRoot|SystemDrive|windir|ComSpec|TEMP|TMP|LANG|TMPDIR|AGENT_PROFILE|AGENT_SESSION_DIR|AGENT_LOT|HOMEDRIVE|HOMEPATH|LOGONSERVER|USERDOMAIN|USERNAME|USERPROFILE|PROMPT)$/i.test(k));
    assert.deepEqual(extra, []);
    const noLot = jsonOut(await scriptHandle(sess())({ bundle: "b1", file: "echo.mjs" }, sig()));
    assert.equal("AGENT_LOT" in noLot.env, false);
  } finally { delete process.env.SCRIPT_TEST_SECRET; if (oldToken === undefined) delete process.env.INTERNAL_TOKEN; else process.env.INTERNAL_TOKEN = oldToken; }
});

test("scripts: 인자 모양이 틀리면 실행 전에 거절", async () => {
  const { sess } = setup();
  const h = scriptHandle(sess());
  for (const args of ["x", [1], ["a\0b"], ["x".repeat(1001)], Array(33).fill("a")]) await assert.rejects(h({ bundle: "b1", file: "echo.mjs", args }, sig()), /args must be/);
});

test("scripts: 0이 아닌 종료 코드는 결과로 돌려주고, 로그 한 줄에 인자 값은 없다", async () => {
  const { sess, logs } = setup();
  const text = await scriptHandle(sess())({ bundle: "b1", file: "fail.js", args: ["SECRET-ARG"] }, sig());
  assert.match(text, /^종료 코드: 3\n/);
  assert.ok(text.includes("partial") && text.includes("boom"), text);
  assert.equal(logs.length, 1);
  assert.match(logs[0]!, /^run_script profile=p session=s1 bundle=b1 file=fail\.js exit=3 ms=\d+$/);
  assert.ok(!logs[0]!.includes("SECRET-ARG"));
});

test("scripts: 출력은 끝 64KB만, 잘린 첫 글자는 버린다", async () => {
  const { sess } = setup();
  const text = await scriptHandle(sess())({ bundle: "b1", file: "big.mjs" }, sig());
  const out = text.split("출력:\n")[1]!;
  assert.ok(text.includes("끝 64KB만"), text.slice(0, 200));
  assert.ok(out.endsWith("가".repeat(10) + "END"));
  assert.ok(Buffer.byteLength(out) <= 64 * 1024 && !out.includes("\ufffd"));
  assert.ok(out.startsWith("\uac00"));
});

test("scripts: 시간 초과는 프로세스 트리를 끝내고 결과로 알린다", async () => {
  const { sess, sessionDir, logs } = setup();
  const text = await scriptHandle(sess({ timeoutSec: 1 }))({ bundle: "b1", file: "tree.mjs" }, sig());
  assert.match(text, /^시간 초과: 1초/);
  assert.match(logs[0]!, /exit=timeout/);
  const pid = Number(readFileSync(path.join(sessionDir, "child.pid"), "utf8"));
  for (let i = 0; i < 50 && alive(pid); i++) await sleep(100);
  assert.equal(alive(pid), false);
});

test("scripts: 한 세션에서 동시에 둘째 실행은 거절하고, 끝나면 다시 된다", async () => {
  const { sess } = setup();
  const h = scriptHandle(sess());
  const first = h({ bundle: "b1", file: "slow.mjs" }, sig());
  await sleep(20);
  await assert.rejects(h({ bundle: "b1", file: "echo.mjs" }, sig()), /another script is running/);
  assert.match(await first, /slow done/);
  assert.match(await h({ bundle: "b1", file: "echo.mjs" }, sig()), /^종료 코드: 0/);
});

test("scripts: signal이 중단되면 프로세스를 끝내고 cancelled", async () => {
  const { sess, sessionDir, logs } = setup();
  const ctl = new AbortController();
  const run = scriptHandle(sess())({ bundle: "b1", file: "tree.mjs" }, ctl.signal);
  for (let i = 0; i < 50 && !existsSync(path.join(sessionDir, "child.pid")); i++) await sleep(100);
  const t0 = Date.now();
  ctl.abort();
  await assert.rejects(run, /cancelled/);
  assert.ok(Date.now() - t0 < 10_000, `${Date.now() - t0} ms`); // well before the 30 s script timeout would end it
  assert.match(logs[0]!, /exit=cancelled/);
  const pid = Number(readFileSync(path.join(sessionDir, "child.pid"), "utf8"));
  for (let i = 0; i < 50 && alive(pid); i++) await sleep(100);
  assert.equal(alive(pid), false);
});

test("scripts: .bat은 안전한 인자만 받는다 (Windows)", { skip: process.platform !== "win32" }, async () => {
  const { sess, marker } = setup();
  const h = scriptHandle(sess());
  assert.match(await h({ bundle: "b1", file: "hello.bat", args: ["abc", "C:\\x/y-1.2"] }, sig()), /BAT abc C:\\x\/y-1\.2/);
  for (const bad of ["a&b", "a b", "%PATH%", "a\"b", "a|b", "a^b", "", "a,b"]) await assert.rejects(h({ bundle: "b1", file: "hello.bat", args: [bad] }, sig()), /\.bat and \.cmd/, bad);
  assert.equal(existsSync(marker), false);
});

// Every runner of RUNNERS really runs one file through the handle: an argument with a space arrives whole and the exit code is kept.
// A runner that is not installed (or, for .sh on Windows, whose bash cannot open a Windows path) is not listed: the test skips then.
const RUNS: [string, string, RegExp][] = [
  ["probe.ps1", "param($a, $b)\r\nWrite-Output \"PS [$a] [$b]\"\r\nexit 7\r\n", /PS \[a b\] \[c\]/],
  ["probe.py", "import sys\nprint('PY', sys.argv[1:])\nsys.exit(7)\n", /PY \['a b', 'c'\]/],
  ["probe.sh", "echo \"SH [$1] [$2]\"\nexit 7\n", /SH \[a b\] \[c\]/],
];
for (const [file, body, want] of RUNS) {
  test(`scripts: ${file}를 실제 실행기로 돌려 출력, 공백 있는 인자, 종료 코드를 확인한다`, async (t) => {
    const { root, b1, sess } = setup();
    writeFileSync(path.join(b1, file), body);
    if (!(await listBundle(root, "b1"))!.files.some((f) => f.name === file)) return t.skip(`${file}: 이 컴퓨터에 쓸 수 있는 실행기가 없어 목록에 없다`);
    const out = await scriptHandle(sess())({ bundle: "b1", file, args: ["a b", "c"] }, sig());
    assert.match(out, /^종료 코드: 7\n/);
    assert.match(out, want);
  });
}

test("scriptRootFrom: 비우면 기본 위치, 직접 준 값은 절대 경로이고 있는 폴더이며 다른 폴더와 겹치지 않아야 한다", () => {
  const { base, root } = setup();
  assert.equal(scriptRootFrom(undefined, "/nfs", []), path.join("/nfs", "agent", "run_script"));
  assert.equal(scriptRootFrom("", "/nfs", []), path.join("/nfs", "agent", "run_script"));
  assert.throws(() => scriptRootFrom("rel/dir", "/nfs", []), /not an absolute path/);
  assert.throws(() => scriptRootFrom(path.join(base, "missing"), "/nfs", []), /not an existing folder/);
  writeFileSync(path.join(base, "f"), "");
  assert.throws(() => scriptRootFrom(path.join(base, "f"), "/nfs", []), /not an existing folder/);
  assert.equal(scriptRootFrom(root, "/nfs", [path.join(base, "session")]), root);
  assert.throws(() => scriptRootFrom(root, "/nfs", [base]), /overlaps/);
  assert.throws(() => scriptRootFrom(root, "/nfs", [path.join(root, "b1")]), /overlaps/);
});

test("에이전트 서버는 잘못 준 SCRIPT_ROOT, RUN_PATH_ROOTS, SCRIPT_TIMEOUT_SEC로 시작하지 않는다", () => {
  const { base, root } = setup();
  const main = path.resolve(import.meta.dirname, "../../src/agent-server/main.ts");
  const run = (extra: Record<string, string>) => spawnSync(process.execPath, [main], {
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NFS_ROOT: path.join(base, "nfs"), LOG_ROOT: path.join(base, "logs"), INTERNAL_TOKEN: "t", ADVERTISE_ADDR: "127.0.0.1:1", PORT: "65534", LOCAL_RUN_DIR: path.join(base, "run"), ...extra },
    encoding: "utf8", timeout: 20_000,
  });
  for (const [extra, msg] of [
    [{ SCRIPT_ROOT: "rel/dir" }, /SCRIPT_ROOT: "rel\/dir" is not an absolute path/],
    [{ SCRIPT_ROOT: path.join(base, "missing") }, /is not an existing folder/],
    [{ SCRIPT_ROOT: path.join(root, "b1"), EXTRA_PATH_ROOTS: root }, /SCRIPT_ROOT: .* overlaps EXTRA_PATH_ROOTS/],
    [{ SCRIPT_ROOT: root, LIBRARY_ROOTS: path.join(root, "b1") }, /SCRIPT_ROOT: .* overlaps/],
    // RUN_PATH_ROOTS stays apart from every writable range, either direction (the run-path range is never handed to a session).
    [{ EXTRA_PATH_ROOTS: path.join(base, "e"), RUN_PATH_ROOTS: path.join(base, "e", "r") }, /RUN_PATH_ROOTS: .* overlaps EXTRA_PATH_ROOTS, LIBRARY_ROOTS or SCRIPT_ROOT/],
    [{ EXTRA_PATH_ROOTS: path.join(base, "e", "r"), RUN_PATH_ROOTS: path.join(base, "e") }, /RUN_PATH_ROOTS: .* overlaps EXTRA_PATH_ROOTS/],
    [{ LIBRARY_ROOTS: path.join(base, "l"), RUN_PATH_ROOTS: path.join(base, "l") }, /RUN_PATH_ROOTS: .* overlaps/],
    [{ SCRIPT_ROOT: root, RUN_PATH_ROOTS: path.join(root, "b1") }, /RUN_PATH_ROOTS: .* overlaps/],
    [{ RUN_PATH_ROOTS: path.join(base, "nfs", "agent", "t") }, /RUN_PATH_ROOTS: .* overlaps a folder that must stay private/],
    // The log structurer's run folder (copies of model keys), set or its default under the temp folder.
    [{ WIKI_RUN_DIR: path.join(base, "w"), RUN_PATH_ROOTS: path.join(base, "w", "r") }, /RUN_PATH_ROOTS: .* overlaps a folder that must stay private/],
    [{ TMPDIR: base, TEMP: base, TMP: base, RUN_PATH_ROOTS: path.join(base, "lot-wiki-run") }, /RUN_PATH_ROOTS: .* overlaps a folder that must stay private/],
    [{ SCRIPT_TIMEOUT_SEC: "0" }, /SCRIPT_TIMEOUT_SEC must be an integer between 1 and 86400/],
    [{ DRAIN_SEC: "3601" }, /DRAIN_SEC must be an integer between 0 and 3600, got "3601"/],
  ] as const) {
    const r = run(extra as Record<string, string>);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, msg);
  }
});

test("scriptBlock: 묶음 이름, 파일, README를 싣는다", async () => {
  const { root } = setup();
  const block = scriptBlock([(await listBundle(root, "b1"))!], 300);
  assert.ok(block.startsWith("\n[스크립트]\n"));
  assert.ok(block.includes("- b1: big.mjs, echo.mjs, fail.js"));
  assert.ok(block.includes("  설명 (README.md):\n  사용법\n"));
  assert.ok(block.includes("300초"));
  assert.ok(block.includes("- 종료 코드가 0이 아니면 출력을 읽고 실패 이유를 답에 밝힌다. 같은 인자로 그대로 다시 실행하지 않는다.\n"));
});
