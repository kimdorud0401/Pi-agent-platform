import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { paths } from "../../src/shared/paths.ts";
import { listProfiles, loadProfile, ProfileError, runtimeAtLeast15 } from "../../src/shared/profile.ts";

const root = await mkdtemp(join(tmpdir(), "profile-test-"));
const P = paths(root, join(root, "logs"));
after(() => rm(root, { recursive: true, force: true }));

async function put(name: string, body: unknown) {
  const dir = P.profileDir(name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "profile.json"), typeof body === "string" ? body : JSON.stringify(body));
}

const ok = { agent: "pi", runtimeVersion: "1.5.2", model: "internal/m" };

async function assert422(name: string, body: unknown, reason: string) {
  await put(name, body);
  await assert.rejects(loadProfile(P, name), (e: any) =>
    e instanceof ProfileError && e.statusCode === 422 && e.message.includes(reason));
}

test("기본값 채움", async () => {
  await put("p1", ok);
  const p = await loadProfile(P, "p1");
  assert.deepEqual(p.tools, ["read", "grep", "find", "ls"]);
  assert.equal(p.idleTimeoutSec, 600);
  assert.equal(p.attachLotSummary, true);
  assert.equal(p.isolation, "account");
  assert.equal(p.allowShellWithoutContainer, false);
  assert.equal(p.name, "p1");
  assert.equal(p.agent, "pi");
  assert.equal(p.runtimeVersion, "1.5.2");
  assert.equal(p.model, "internal/m");
  assert.equal(p.agentDir, join(P.profileDir("p1"), "agent"));
  assert.equal("responseSchema" in p, false);
});

test("지정한 값은 기본값을 덮는다", async () => {
  await put("p-full", {
    ...ok, tools: ["read"], idleTimeoutSec: 30, attachLotSummary: false,
    responseSchema: { type: "object" },
  });
  const p = await loadProfile(P, "p-full");
  assert.deepEqual(p.tools, ["read"]);
  assert.equal(p.idleTimeoutSec, 30);
  assert.equal(p.attachLotSummary, false);
  assert.deepEqual(p.responseSchema, { type: "object" });
});

test("skills: 적힌 이름을 돌려주고, 없으면 []", async () => {
  await put("p-skills", { ...ok, skills: ["a", "b"] });
  assert.deepEqual((await loadProfile(P, "p-skills")).skills, ["a", "b"]);
  await put("p-noskills", ok);
  assert.deepEqual((await loadProfile(P, "p-noskills")).skills, []);
});

test("model 없으면 422", async () => assert422("p-nomodel", { agent: "pi", runtimeVersion: "1.5.2" }, "model"));
test("model이 빈 문자열이면 422", async () => assert422("p-emptymodel", { ...ok, model: "" }, "model"));
test("runtimeVersion 없으면 422", async () => assert422("p-nover", { agent: "pi", model: "m" }, "runtimeVersion"));
test("agent가 pi가 아니면 422", async () => assert422("p-agent", { ...ok, agent: "other" }, "agent"));

test("bash가 있는데 격리 없으면 422", async () => {
  await assert422("p2", { ...ok, tools: ["read", "bash"] }, "allowShellWithoutContainer");
});
test("write, edit도 같은 규칙", async () => {
  await assert422("p2w", { ...ok, tools: ["write"] }, "allowShellWithoutContainer");
  await assert422("p2e", { ...ok, tools: ["edit"] }, "allowShellWithoutContainer");
});
test("allowShellWithoutContainer면 허용", async () => {
  await put("p3", { ...ok, tools: ["bash"], allowShellWithoutContainer: true });
  const p = await loadProfile(P, "p3");
  assert.deepEqual(p.tools, ["bash"]);
  assert.equal(p.allowShellWithoutContainer, true);
});

test("자유 프로파일: 기본은 false, 셸 도구에 allowShellWithoutContainer가 없어도 되고, 컨테이너와 함께면 422", async () => {
  await put("pf0", ok);
  assert.equal((await loadProfile(P, "pf0")).free, false);
  await put("pf1", { ...ok, free: true, tools: ["read", "bash"] });
  const p = await loadProfile(P, "pf1");
  assert.equal(p.free, true);
  assert.equal(p.allowShellWithoutContainer, false);
  await assert422("pf2", { ...ok, free: true, isolation: "container" }, 'free cannot be used with isolation "container"');
  await assert422("pf3", { ...ok, free: "yes" }, "free must be a boolean");
});

test("일 나눠 맡기기(orchestrate): 기본은 false, 자유 프로파일에서만 켜지고 아니면 거절 없이 꺼진 것으로 본다", async () => {
  await put("po0", { ...ok, free: true });
  assert.equal((await loadProfile(P, "po0")).orchestrate, false);
  await put("po1", { ...ok, free: true, orchestrate: true });
  assert.equal((await loadProfile(P, "po1")).orchestrate, true);
  await put("po2", { ...ok, orchestrate: false });
  assert.equal((await loadProfile(P, "po2")).orchestrate, false);
  await put("po3", { ...ok, orchestrate: true });
  assert.equal((await loadProfile(P, "po3")).orchestrate, false);
  await put("po5", { ...ok, free: false, orchestrate: true });
  assert.equal((await loadProfile(P, "po5")).orchestrate, false);
  await assert422("po4", { ...ok, free: true, orchestrate: "yes" }, "orchestrate must be a boolean");
});

test("확인 카드(confirmCards): 없으면 켬, false는 끔, 불리언이 아니면 422", async () => {
  await put("pc0", { ...ok });
  assert.equal((await loadProfile(P, "pc0")).confirmCards, true);
  await put("pc1", { ...ok, confirmCards: false });
  assert.equal((await loadProfile(P, "pc1")).confirmCards, false);
  await assert422("pc2", { ...ok, confirmCards: "yes" }, "confirmCards must be a boolean");
});

test("isolation container는 allowShellWithoutContainer 없이 셸 도구 허용", async () => {
  await put("p4", { ...ok, isolation: "container", tools: ["bash"] });
  const p = await loadProfile(P, "p4");
  assert.equal(p.isolation, "container");
  assert.deepEqual(p.tools, ["bash"]);
  await put("p4b", { ...ok, isolation: "container", tools: ["read"], allowShellWithoutContainer: true });
  await loadProfile(P, "p4b");
  await put("p4c", { ...ok, isolation: "container", tools: ["Bad Tool"] });
  await assert.rejects(loadProfile(P, "p4c"), (e: any) => e instanceof ProfileError && e.statusCode === 422);
  await put("p4d", ok);
  assert.equal((await loadProfile(P, "p4d")).isolation, "account");
});

test("isolation 값이 잘못되면 422", async () => assert422("p-iso", { ...ok, isolation: "vm" }, "isolation"));
test("tools가 배열이 아니면 422", async () => assert422("p-tools", { ...ok, tools: "read" }, "tools"));
test("tools에 빈 문자열이 있으면 422", async () => assert422("p-tools2", { ...ok, tools: ["read", ""] }, "tools"));
test("idleTimeoutSec이 양수가 아니면 422", async () => {
  await assert422("p-idle0", { ...ok, idleTimeoutSec: 0 }, "idleTimeoutSec");
  await assert422("p-idlestr", { ...ok, idleTimeoutSec: "10" }, "idleTimeoutSec");
});
test("responseSchema가 객체가 아니면 422", async () => assert422("p-schema", { ...ok, responseSchema: "x" }, "responseSchema"));
test("깨진 profile.json은 422", async () => {
  await put("p-bad", "{");
  await assert.rejects(loadProfile(P, "p-bad"), (e: any) => e instanceof ProfileError && e.statusCode === 422);
});

test("profile.json을 읽을 수 없으면 422가 아닌 오류를 그대로 던진다", async () => {
  await mkdir(join(P.profileDir("p-dir"), "profile.json"), { recursive: true });
  await assert.rejects(loadProfile(P, "p-dir"), (e: any) =>
    !(e instanceof ProfileError && e.statusCode === 422) && e.code === "EISDIR");
});

test("없는 프로파일은 404", async () => {
  await assert.rejects(loadProfile(P, "no-such"), (e: any) => e instanceof ProfileError && e.statusCode === 404);
});
test("이름에 ..이면 400", async () => {
  await assert.rejects(loadProfile(P, "../x"), (e: any) => e.statusCode === 400);
});

test("listProfiles는 profile.json이 있는 폴더만 정렬해서 돌려준다", async () => {
  const r = await mkdtemp(join(tmpdir(), "profile-list-"));
  const q = paths(r, join(r, "logs"));
  try {
    assert.deepEqual(await listProfiles(q), []);
    for (const n of ["zeta", "alpha"]) {
      await mkdir(q.profileDir(n), { recursive: true });
      await writeFile(join(q.profileDir(n), "profile.json"), "not checked here");
    }
    await mkdir(q.profileDir("nofile"), { recursive: true });
    assert.deepEqual(await listProfiles(q), ["alpha", "zeta"]);
  } finally {
    await rm(r, { recursive: true, force: true });
  }
});

test("I2: 도구 이름 형식이 틀리면 422 (쉼표, 공백, 대문자)", async () => {
  for (const [i, t] of ["read,bash", " bash", "Bash", "bash ", "re ad", "1x"].entries()) {
    await assert422(`i2f${i}`, { ...ok, tools: [t] }, "tool name");
    await put(`i2g${i}`, { ...ok, tools: [t], allowShellWithoutContainer: true }); // the shell flag does not excuse a bad name
    await assert.rejects(loadProfile(P, `i2g${i}`), (e: any) => e.statusCode === 422);
  }
});

test("I2: 기본 도구가 아니면(powershell, 모르는 도구 포함) allowShellWithoutContainer가 필요", async () => {
  for (const [i, t] of ["powershell", "frobnicate", "bash", "write", "edit"].entries()) {
    await assert422(`i2h${i}`, { ...ok, tools: ["read", t] }, "allowShellWithoutContainer");
    await put(`i2i${i}`, { ...ok, tools: ["read", t], allowShellWithoutContainer: true });
    assert.deepEqual((await loadProfile(P, `i2i${i}`)).tools, ["read", t]);
  }
  await put("i2j", { ...ok, tools: ["read", "grep", "find", "ls"] });
  assert.equal((await loadProfile(P, "i2j")).tools.length, 4);
});

test("I2: attachLotSummary가 불리언이 아니면 422", async () => {
  for (const [i, v] of ["false", 0, null, {}].entries()) await assert422(`i2k${i}`, { ...ok, attachLotSummary: v }, "attachLotSummary");
  await put("i2l", { ...ok, attachLotSummary: false });
  assert.equal((await loadProfile(P, "i2l")).attachLotSummary, false);
});

test("validateProfile은 loadProfile과 같은 메시지로 거부", async () => {
  const { validateProfile } = await import("../../src/shared/profile.ts");
  for (const raw of [{ ...ok, agent: "x" }, { ...ok, tools: ["bash"] }]) {
    await put("v1", raw);
    const viaLoad = await loadProfile(P, "v1").catch((e) => e.message);
    assert.throws(() => validateProfile("v1", raw, P.profileDir("v1")), (e: any) => e instanceof ProfileError && e.statusCode === 422 && e.message === viaLoad);
  }
});

test("runtimeAtLeast15", () => {
  for (const v of ["1.5.2", "1.5", "2.0.0", "1.10.0", "dev"]) assert.equal(runtimeAtLeast15(v), true, v);
  for (const v of ["1", "1.4.9", "0.99.0", "", undefined, 15]) assert.equal(runtimeAtLeast15(v), false, String(v));
});

test("D-2 플래그: 없으면 true, false 유지, 불리언이 아니면 422", async () => {
  await put("f1", ok);
  const d = await loadProfile(P, "f1");
  assert.deepEqual([d.piContextFiles, d.piMcp, d.piExtensions, d.mcpTools], [true, true, true, []]);
  await put("f2", { ...ok, piContextFiles: false, piMcp: false, piExtensions: false });
  const f = await loadProfile(P, "f2");
  assert.deepEqual([f.piContextFiles, f.piMcp, f.piExtensions], [false, false, false]);
  for (const k of ["piContextFiles", "piMcp", "piExtensions"]) await assert422(`f3${k}`, { ...ok, [k]: "false" }, k);
});

test("mcpTools: 형식에 안 맞으면 422", async () => {
  await put("m1", { ...ok, mcpTools: ["codemode", "tool_search", "mcp__a_b__*"] });
  assert.equal((await loadProfile(P, "m1")).mcpTools.length, 3);
  for (const [i, v] of ["bash", "mcp__a__b", "mcp__a b__*"].entries()) await assert422(`m2${i}`, { ...ok, mcpTools: [v] }, "mcpTools");
  await assert422("m3", { ...ok, mcpTools: "codemode" }, "mcpTools");
  await assert422("m4", { ...ok, modelRefs: [""] }, "modelRefs");
});

test("extraPaths, allowSessionPaths: 기본값, 모양 검사, 그대로 실림", async () => {
  await put("e1", ok);
  const d = await loadProfile(P, "e1");
  assert.deepEqual([d.extraPaths, d.allowSessionPaths], [[], false]);
  const x = join(root, "x");
  await put("e2", { ...ok, extraPaths: [{ path: x, write: true }], allowSessionPaths: true });
  const g = await loadProfile(P, "e2");
  assert.deepEqual([g.extraPaths, g.allowSessionPaths], [[{ path: x, write: true }], true]);
  await assert422("e3", { ...ok, extraPaths: [{ path: "rel" }] }, "extraPaths");
  await assert422("e4", { ...ok, allowSessionPaths: "yes" }, "allowSessionPaths");
  await assert422("e5", { ...ok, sessionWorkspace: "yes" }, "sessionWorkspace");
  assert.equal(d.sessionWorkspace, false);
});

test("codePullRequests: 기본값 false, true 통과, 불리언이 아니면 422", async () => {
  await put("p0", ok);
  assert.equal((await loadProfile(P, "p0")).codePullRequests, false);
  await put("p1", { ...ok, codePullRequests: true });
  assert.equal((await loadProfile(P, "p1")).codePullRequests, true);
  await assert422("p2", { ...ok, codePullRequests: "yes" }, "codePullRequests must be a boolean");
});

test("codeRepos: 기본값 [], 올바른 이름 통과, 잘못된 모양은 422", async () => {
  await put("c0", ok);
  assert.deepEqual((await loadProfile(P, "c0")).codeRepos, []);
  await put("c1", { ...ok, codeRepos: ["r1", "r2"] });
  assert.deepEqual((await loadProfile(P, "c1")).codeRepos, ["r1", "r2"]);
  const many = Array.from({ length: 21 }, (_, i) => `r${i}`);
  for (const [i, bad] of [{ a: 1 }, ["r1", 5], ["../x"], ["r1", "r1"], many].entries()) await assert422(`c${i + 2}`, { ...ok, codeRepos: bad }, "codeRepos");
  await put("c8", { ...ok, codeRepos: many.slice(0, 20) });
  assert.equal((await loadProfile(P, "c8")).codeRepos.length, 20);
});

test("scripts: 기본값 [], 올바른 이름 통과, 잘못된 모양은 422", async () => {
  await put("s0", ok);
  assert.deepEqual((await loadProfile(P, "s0")).scripts, []);
  await put("s1", { ...ok, scripts: ["b1", "b2"] });
  assert.deepEqual((await loadProfile(P, "s1")).scripts, ["b1", "b2"]);
  const many = Array.from({ length: 21 }, (_, i) => `b${i}`);
  for (const [i, bad] of [{ a: 1 }, ["b1", 5], ["../x"], ["a/b"], ["b1", "b1"], many].entries()) await assert422(`s${i + 2}`, { ...ok, scripts: bad }, "scripts must be an array");
  await put("s9", { ...ok, scripts: many.slice(0, 20) });
  assert.equal((await loadProfile(P, "s9")).scripts.length, 20);
});

test("subscriptionRefs: default, valid, invalid", async () => {
  await put("sub0", ok);
  assert.deepEqual((await loadProfile(P, "sub0")).subscriptionRefs, []);
  await put("sub1", { ...ok, subscriptionRefs: ["anthropic/claude-a"] });
  assert.deepEqual((await loadProfile(P, "sub1")).subscriptionRefs, ["anthropic/claude-a"]);
  const reason = "subscriptionRefs must be an array of <provider>/<model> for a subscription provider";
  await assert422("sub2", { ...ok, subscriptionRefs: ["vllm/a"] }, reason);
  await assert422("sub3", { ...ok, subscriptionRefs: "anthropic/a" }, reason);
});

test("extensions: 기본값 [], 보관함 이름 통과, 잘못된 모양은 422", async () => {
  await put("e0", ok);
  assert.deepEqual((await loadProfile(P, "e0")).extensions, []);
  await put("e1", { ...ok, extensions: ["my-ext", "b2"] });
  assert.deepEqual((await loadProfile(P, "e1")).extensions, ["my-ext", "b2"]);
  const many = Array.from({ length: 51 }, (_, i) => `x${i}`);
  for (const [i, bad] of [{ a: 1 }, ["a", 5], ["../x"], ["A"], ["a--b"], ["a", "a"], ["x".repeat(65)], many].entries()) await assert422(`e${i + 2}`, { ...ok, extensions: bad }, "extensions must be an array");
});
