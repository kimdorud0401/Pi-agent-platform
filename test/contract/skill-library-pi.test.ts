// Real-Pi contract test for the skill library reference (needs env PI_CLI, or tools/pi-runtime via npm run test:pi): Pi loads skill folders passed
// with --skill from outside its agent dir, an agent/skills folder of the same name wins, and --no-skills keeps out the home, cwd and settings skills.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { JsonlProcess } from "../../src/agent-server/jsonl-process.ts";
import { piArgs, piEnv } from "../../src/agent-server/pi-adapter.ts";
import { createSessionStart } from "../../src/agent-server/session-start.ts";
import { paths } from "../../src/shared/paths.ts";
import { loadProfile } from "../../src/shared/profile.ts";
import { startFakeModel } from "../fixtures/fake-model.mjs";

const T = { skip: !process.env.PI_CLI, timeout: 60000 };
const md = (name: string, desc: string) => `---\nname: ${name}\ndescription: ${desc}\n---\nbody of ${name}\n`;
const skill = (dir: string, name: string, desc = `${name} from ${path.basename(dir)}`) => { mkdirSync(path.join(dir, name), { recursive: true }); writeFileSync(path.join(dir, name, "SKILL.md"), md(name, desc)); };

// A profile on Pi 1.5 with nothing of its own; `lib` stands for the skill library (outside the run copy), `home` for the server account's home.
function setup(baseUrl = "http://127.0.0.1:9/v1") { // nothing listens on port 9: get_commands never calls the model
  const root = mkdtempSync(path.join(tmpdir(), "skill-pi-"));
  const p = paths(path.join(root, "nfs"), path.join(root, "logs"));
  const lib = path.join(root, "lib"), home = path.join(root, "home"), outside = path.join(root, "outside");
  const agent = path.join(p.profileDir("p"), "agent");
  mkdirSync(agent, { recursive: true });
  writeFileSync(path.join(p.profileDir("p"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.0", model: "internal/fake", piExtensions: false, piContextFiles: false, piMcp: false }));
  writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { internal: { baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }] } } }));
  skill(path.join(home, ".agents", "skills"), "home-skill");
  const start = createSessionStart({ nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), localRunDir: path.join(root, "local"), extraPathRoots: [], cliPathFor: () => process.env.PI_CLI ?? "" });
  const spec = async () => {
    const now = new Date().toISOString(), meta = { id: randomUUID(), profile: "p", owner: "u", filesDir: "pi" as const, createdAt: now, lastUsedAt: now };
    mkdirSync(path.join(p.sessionDir("p", meta.id), "pi"), { recursive: true });
    return start.specFor(await loadProfile(p, "p"), meta);
  };
  // Starts Pi with the spec's arguments plus `extra`, the home swapped for `home`; resolves the skill commands as name -> description.
  type Spec = Awaited<ReturnType<typeof spec>>;
  const skills = async (extra: string[] | ((s: Spec) => string[]), before?: (s: Spec) => void) => {
    const s = await spec();
    before?.(s);
    const proc = new JsonlProcess(process.execPath, [s.cliPath, ...piArgs(s, typeof extra === "function" ? extra(s) : extra)],{ cwd: s.cwd, env: { ...piEnv(s), HOME: home, USERPROFILE: home } });
    try {
      const r = await proc.request({ type: "get_commands" });
      assert.equal(r.success, true, JSON.stringify(r));
      return Object.fromEntries((r.data.commands as { name: string; source: string; description: string }[]).filter((c) => c.source === "skill").map((c) => [c.name, c.description]));
    } finally { await proc.stop(0); }
  };
  return { root, p, lib, home, outside, agent, spec, skills, done: () => rmSync(root, { recursive: true, force: true }) };
}

test("실제 Pi: agentDir 밖의 --skill 폴더가 skill:<이름>으로 나온다", T, async () => {
  const e = setup();
  try {
    skill(e.lib, "alpha");
    const got = await e.skills(["--no-skills", "--skill", path.join(e.lib, "alpha")]);
    assert.equal(got["skill:alpha"], "alpha from lib", JSON.stringify(got));
  } finally { e.done(); }
});

test("실제 Pi: 같은 이름이 agent/skills에도 있으면 그쪽을 쓴다(그래서 복사하지 않는다)", T, async () => {
  const e = setup();
  try {
    skill(e.lib, "alpha");
    skill(path.join(e.agent, "skills"), "alpha", "alpha from the profile copy");
    const got = await e.skills(["--skill", path.join(e.lib, "alpha")]);
    assert.equal(got["skill:alpha"], "alpha from the profile copy", JSON.stringify(got));
  } finally { e.done(); }
});

test("실제 Pi: --skill 여러 개와 손으로 넣은 다른 이름이 함께 나온다", T, async () => {
  const e = setup();
  try {
    skill(e.lib, "alpha"); skill(e.lib, "beta"); skill(path.join(e.agent, "skills"), "local");
    const got = await e.skills(["--skill", path.join(e.lib, "alpha"), "--skill", path.join(e.lib, "beta")]);
    for (const n of ["skill:alpha", "skill:beta", "skill:local"]) assert.ok(n in got, `${n} not in ${JSON.stringify(got)}`);
  } finally { e.done(); }
});

test("실제 Pi: 없는 폴더를 --skill로 받았을 때", T, async () => {
  const e = setup();
  try {
    skill(e.lib, "alpha");
    const got = await e.skills(["--no-skills", "--skill", path.join(e.lib, "gone"), "--skill", path.join(e.lib, "alpha")]);
    assert.ok("skill:alpha" in got, JSON.stringify(got)); // Pi starts and loads the others
  } finally { e.done(); }
});

test("실제 Pi: 읽기 전용 스킬 폴더도 읽힌다", T, async () => {
  const e = setup();
  const dir = path.join(e.lib, "alpha");
  try {
    skill(e.lib, "alpha");
    chmodSync(path.join(dir, "SKILL.md"), 0o444); chmodSync(dir, 0o555);
    const got = await e.skills(["--no-skills", "--skill", dir]);
    assert.ok("skill:alpha" in got, JSON.stringify(got));
  } finally { chmodSync(dir, 0o755); chmodSync(path.join(dir, "SKILL.md"), 0o644); e.done(); }
});

test("실제 Pi: --no-skills가 없으면 홈의 스킬이 실린다(지금 동작)", T, async () => {
  const e = setup();
  try {
    const got = await e.skills([]);
    assert.ok("skill:home-skill" in got, JSON.stringify(got));
  } finally { e.done(); }
});

test("실제 Pi: --no-skills면 홈, 작업 폴더, settings.json의 skills 배열에 둔 스킬이 실리지 않는다", T, async () => {
  const e = setup();
  try {
    skill(e.lib, "alpha"); skill(e.outside, "listed");
    writeFileSync(path.join(e.agent, "settings.json"), JSON.stringify({ skills: [e.outside] }));
    const got = await e.skills(["--no-skills", "--skill", path.join(e.lib, "alpha")], (s) => { skill(path.join(s.cwd, ".agents", "skills"), "cwd-a"); skill(path.join(s.cwd, ".pi", "skills"), "cwd-b"); });
    assert.deepEqual(Object.keys(got), ["skill:alpha"]);
  } finally { e.done(); }
});

test("실제 Pi: settings.json의 skills 배열은 --no-skills가 없으면 실린다(지금 동작)", T, async () => {
  const e = setup();
  try {
    skill(e.outside, "listed");
    writeFileSync(path.join(e.agent, "settings.json"), JSON.stringify({ skills: [e.outside] }));
    const got = await e.skills([]);
    assert.ok("skill:listed" in got, JSON.stringify(got));
  } finally { e.done(); }
});

test("실제 Pi: --no-approve만으로 작업 폴더의 스킬이 실리지 않는다", T, async () => {
  const e = setup();
  try {
    const got = await e.skills([], (s) => { skill(path.join(s.cwd, ".agents", "skills"), "cwd-a"); skill(path.join(s.cwd, ".pi", "skills"), "cwd-b"); });
    assert.ok(!("skill:cwd-a" in got) && !("skill:cwd-b" in got), JSON.stringify(got));
  } finally { e.done(); }
});

test("실제 Pi: --skill에 스킬 폴더들을 담은 폴더를 주면 그 아래를 찾는다", T, async () => {
  const e = setup();
  try {
    skill(path.join(e.agent, "skills"), "local-a"); skill(path.join(e.agent, "skills"), "local-b");
    const got = await e.skills((s) => ["--no-skills", "--skill", path.join(s.agentDir, "skills")]);
    assert.deepEqual(Object.keys(got).sort(), ["skill:local-a", "skill:local-b"]);
  } finally { e.done(); }
});

test("실제 Pi: settings.json의 로컬 패키지가 가져온 스킬은 --no-skills에서 빠지고 --skill로 다시 실린다", T, async () => {
  const e = setup();
  try {
    const pkg = path.join(e.root, "pkg");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name: "local-pkg", version: "1.0.0" }));
    skill(path.join(pkg, "skills"), "pkg-skill");
    writeFileSync(path.join(e.agent, "settings.json"), JSON.stringify({ packages: [pkg] }));
    assert.ok("skill:pkg-skill" in (await e.skills([])));
    // Observed on Pi 1.8.0 and 1.5.0: --no-skills drops a settings package's skills too, so they are passed again with --skill (packageSkillRoots).
    const got = await e.skills(["--no-skills"]);
    assert.ok(!("skill:pkg-skill" in got), JSON.stringify(got));
    const back = await e.skills(["--no-skills", "--skill", path.join(pkg, "skills")]);
    assert.ok("skill:pkg-skill" in back, JSON.stringify(back));
  } finally { e.done(); }
});

test("실제 Pi: 스킬을 부르면 기록에 보관함 경로가 남는다", T, async () => {
  const model = await startFakeModel();
  const e = setup(model.baseUrl);
  try {
    skill(e.lib, "alpha");
    const s = await e.spec();
    const proc = new JsonlProcess(process.execPath, [s.cliPath, ...piArgs(s, ["--no-skills", "--skill", path.join(e.lib, "alpha")])], { cwd: s.cwd, env: { ...piEnv(s), HOME: e.home, USERPROFILE: e.home } });
    try {
      const r = await proc.request({ type: "prompt", message: "/skill:alpha" });
      assert.equal(r.success, true, JSON.stringify(r));
      for (const end = Date.now() + 20000; !model.lastBody() && Date.now() < end;) await new Promise((x) => setTimeout(x, 50));
      const sent = JSON.stringify(model.lastBody());
      assert.ok(sent.includes(`location=\\"${JSON.stringify(path.join(e.lib, "alpha", "SKILL.md")).slice(1, -1)}\\"`), sent.slice(0, 2000));
    } finally { await proc.stop(0); }
  } finally { await model.close(); e.done(); }
});
