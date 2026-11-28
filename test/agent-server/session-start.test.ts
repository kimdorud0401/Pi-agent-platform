import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createSessionStart } from "../../src/agent-server/session-start.ts";
import type { StartConfig } from "../../src/agent-server/session-start.ts";
import { paths } from "../../src/shared/paths.ts";
import { loadProfile } from "../../src/shared/profile.ts";
import type { SessionMeta } from "../../src/shared/types.ts";

const FAKE_PI = path.resolve(import.meta.dirname, "../fixtures/fake-pi.mjs");

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

// The start spec without a lease or a process: folders under their own temp root, outside the fake NFS, log and run folders.
function startSetup(profileExtra: object = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "ss-test-"));
  dirs.push(root);
  const nfsRoot = path.join(root, "nfs"), logRoot = path.join(root, "logs"), localRunDir = path.join(root, "local");
  const p = paths(nfsRoot, logRoot);
  const prof = p.profileDir("p1");
  mkdirSync(path.join(prof, "agent", "skills"), { recursive: true });
  writeFileSync(path.join(prof, "agent", "marker.txt"), "marker");
  const ext = mkdtempSync(path.join(tmpdir(), "ss-extra-"));
  dirs.push(ext);
  const [A, B] = ["a", "b"].map((n) => { mkdirSync(path.join(ext, n)); return realpathSync.native(path.join(ext, n)); });
  const writeProfile = (extra: object) => writeFileSync(path.join(prof, "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake", ...extra }));
  writeProfile(profileExtra);
  const roots = [ext];
  const { specFor } = createSessionStart({ nfsRoot, logRoot, localRunDir, extraPathRoots: roots, cliPathFor: () => FAKE_PI });
  const load = () => loadProfile(p, "p1");
  // The shape SessionManager.create writes for a new session.
  const meta = (over: Partial<SessionMeta> = {}): SessionMeta => {
    const now = new Date().toISOString();
    return { id: randomUUID(), profile: "p1", owner: "u1", filesDir: "pi", createdAt: now, lastUsedAt: now, ...over };
  };
  return { specFor, load, meta, prof, localRunDir, ext, A, B, writeProfile };
}

test("extra paths: specFor가 프로필과 세션 경로를 합쳐 allowedRoots와 fileWriteRoots에 넣음", async () => {
  const { specFor, load, meta, A, B, writeProfile } = startSetup();
  writeProfile({ extraPaths: [{ path: A }], allowSessionPaths: true });
  const spec = await specFor(await load(), meta({ extraPaths: [{ path: A, write: true }, { path: B }] }));
  assert.ok(spec.allowedRoots.includes(A) && spec.allowedRoots.includes(B));
  assert.deepEqual(spec.fileWriteRoots, [path.dirname(spec.sessionDir), A]);
});

test("extra paths: 지시 줄은 실행 폴더의 SYSTEM.md 또는 APPEND_SYSTEM.md에만 붙고 NFS 원본은 그대로", async () => {
  const { specFor, load, meta, prof, A, writeProfile } = startSetup();
  writeProfile({ extraPaths: [{ path: A, write: true }] });
  const specs = [await specFor(await load(), meta())];
  const lots = path.join(path.dirname(path.dirname(prof)), "lots", "<lot>");
  const got = readFileSync(path.join(specs[0]!.agentDir, "APPEND_SYSTEM.md"), "utf8");
  assert.ok(got.startsWith(`\n\n[lot 자료]\n- ${lots} (lot별 정제 결과`), got); // 모든 세션에 lot 자료 위치를 알린다
  const line = got;
  assert.ok(line.endsWith(`\n[추가 경로]\n- ${A} (읽기와 쓰기)\n쓰기는 세션 폴더와 위의 쓰기 경로 안에서만 한다.\n`));
  assert.equal(readFileSync(path.join(specs[0]!.agentDir, "APPEND_SYSTEM.md"), "utf8"), line);
  assert.equal(existsSync(path.join(prof, "agent", "APPEND_SYSTEM.md")), false);
  writeFileSync(path.join(prof, "agent", "SYSTEM.md"), "base");
  specs.push(await specFor(await load(), meta()));
  assert.equal(readFileSync(path.join(specs[1]!.agentDir, "SYSTEM.md"), "utf8"), `base${line}`);
  assert.equal(existsSync(path.join(specs[1]!.agentDir, "APPEND_SYSTEM.md")), false);
  assert.equal(readFileSync(path.join(prof, "agent", "SYSTEM.md"), "utf8"), "base");
  // Pi 1.4: no SYSTEM.md, no append file
  rmSync(path.join(prof, "agent", "SYSTEM.md"));
  writeProfile({ runtimeVersion: "1.4.0", extraPaths: [{ path: A }] });
  specs.push(await specFor(await load(), meta()));
  assert.equal(existsSync(path.join(specs[2]!.agentDir, "APPEND_SYSTEM.md")), false);
});

test("extra paths: 실행 폴더의 SYSTEM.md를 못 읽으면 시작하지 않음", async () => {
  const { specFor, load, meta, prof, A, writeProfile } = startSetup();
  writeProfile({ extraPaths: [{ path: A }] });
  mkdirSync(path.join(prof, "agent", "SYSTEM.md")); // readFile fails with EISDIR on every platform
  await assert.rejects(specFor(await load(), meta()));
});

test("workspace: 프로파일 읽기 경로와 같으면 allowedRoots에 한 번, 쓰기로 올림", async () => {
  const { specFor, load, meta, A, writeProfile } = startSetup();
  writeProfile({ sessionWorkspace: true, extraPaths: [{ path: A }] });
  const spec = await specFor(await load(), meta({ workspace: A }));
  assert.equal(spec.allowedRoots.filter((r) => r === A).length, 1);
  assert.ok(spec.fileWriteRoots!.includes(A));
});

test("workspace: 옵션이 꺼지면 시작 422, 실행 폴더를 만들지 않음", async () => {
  const { specFor, load, meta, localRunDir, A, writeProfile } = startSetup();
  writeProfile({ sessionWorkspace: false });
  const s = meta({ workspace: A });
  await assert.rejects(specFor(await load(), s), (e: any) => e.statusCode === 422 && /no longer takes a workspace/.test(e.message));
  assert.equal(existsSync(path.join(localRunDir, "p1", s.id)), false);
});

test("workspace: 프로파일 경로 8개와 함께여도 시작하고 cwd는 워크스페이스", async () => {
  const { specFor, load, meta, ext, A, writeProfile } = startSetup();
  const many = Array.from({ length: 8 }, (_, i) => { const d = path.join(ext, `m${i}`); mkdirSync(d); return { path: d }; });
  writeProfile({ sessionWorkspace: true, extraPaths: many });
  const spec = await specFor(await load(), meta({ workspace: A }));
  assert.equal(spec.cwd, A);
  assert.equal(spec.allowedRoots.filter((r) => r === A).length, 1);
});

test("workspace: 만든 뒤 폴더가 지워지면 시작 422, 실행 폴더를 만들지 않음", async () => {
  const { specFor, load, meta, localRunDir, A, writeProfile } = startSetup();
  writeProfile({ sessionWorkspace: true });
  const s = meta({ workspace: A });
  rmSync(A, { recursive: true });
  await assert.rejects(specFor(await load(), s), (e: any) => e.statusCode === 422);
  assert.equal(existsSync(path.join(localRunDir, "p1", s.id)), false);
});
