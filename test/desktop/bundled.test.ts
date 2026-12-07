import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
// @ts-expect-error plain JS modules without type declarations
import { attachBundled, bundledState, DEFAULT_ON, droppedLines, setBundledOn } from "../../desktop/lib/bundled.mjs";

const root = mkdtempSync(path.join(tmpdir(), "cowork-bundled-"));
after(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const readdirOf = (d: string) => { try { return readdirSync(d); } catch { return []; } };
const fwd = (p: string) => p.split(path.sep).join("/");
const put = (file: string, text: string) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); };
const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));

/** A bundled folder with both packages intact (unless said otherwise) and a free profile (unless profile is given). */
function setup({ sp = true, sub = true, profile = { free: true } as object | null } = {}) {
  const base = path.join(root, `t${n++}`);
  const bundledDir = path.join(base, "bundled"), profileDir = path.join(base, "nfs", "agent", "profiles", "free"), markerFile = path.join(base, "data", "app", "bundled-packages.json");
  if (sp) put(path.join(bundledDir, "superpowers", "skills", "using-superpowers", "SKILL.md"), "---\nname: using-superpowers\n---\n");
  if (sp) put(path.join(bundledDir, "superpowers", ".pi", "extensions", "superpowers.ts"), "export default () => {};");
  if (sub) {
    const dir = path.join(bundledDir, "pi-subagents", "node_modules", "pi-subagents");
    put(path.join(dir, "package.json"), JSON.stringify({ pi: { extensions: ["./bundle/index.js"] } }));
    put(path.join(dir, "bundle", "index.js"), "export default () => {};");
    put(path.join(bundledDir, "pi-subagents", "package-lock.json"), JSON.stringify({ packages: { "": {}, "node_modules/pi-subagents": {}, "node_modules/jsbi": {} } }));
    put(path.join(bundledDir, "pi-subagents", "node_modules", "jsbi", "package.json"), "{}");
  }
  if (profile) put(path.join(profileDir, "profile.json"), JSON.stringify(profile));
  const logs: string[] = [];
  const o = { bundledDir, profileDir, markerFile, log: (l: string) => logs.push(l) };
  const sPath = fwd(path.join(bundledDir, "superpowers")), pPath = fwd(path.join(bundledDir, "pi-subagents", "node_modules", "pi-subagents"));
  return { ...o, o, logs, sPath, pPath, settingsFile: path.join(profileDir, "agent", "settings.json"), profileFile: path.join(profileDir, "profile.json") };
}

test("기본값: superpowers만 켬, pi-subagents는 설치에 들어 있지만 끔", () => {
  assert.deepEqual(DEFAULT_ON, { superpowers: true, "pi-subagents": false });
});

test("자유 프로파일이 아니거나 profile.json이 없으면 아무것도 쓰지 않음", () => {
  for (const profile of [null, { free: false }, {}]) {
    const t = setup({ profile });
    assert.equal(attachBundled(t.o), null);
    assert.deepEqual(readdirOf(path.dirname(t.markerFile)), []);
    assert.throws(() => readFileSync(t.settingsFile));
  }
});


test("처음: settings.json을 만들고 superpowers만 경로 문자열로 넣고, piExtensions를 한 번 켬", () => {
  const t = setup({ profile: { free: true, piExtensions: false, model: "m" } });
  const r = attachBundled(t.o);
  assert.deepEqual(json(t.settingsFile), { packages: [t.sPath] });
  assert.deepEqual(json(t.markerFile), { packages: { superpowers: { path: t.sPath }, "pi-subagents": { path: null } }, piExtensionsSet: true });
  assert.deepEqual(json(t.profileFile), { free: true, piExtensions: true, model: "m" });
  assert.deepEqual(r, [{ name: "superpowers", on: true, intact: true, attached: true }, { name: "pi-subagents", on: false, intact: true, attached: false }]);
  assert.deepEqual(t.logs, []);
});

test("다른 키와 다른 packages 항목은 그대로, 두 번째 실행은 파일을 바꾸지 않음", () => {
  const t = setup();
  put(t.settingsFile, JSON.stringify({ theme: "dark", packages: ["npm:other@1", { source: "D:/mine", skills: ["a"] }, 7] }));
  attachBundled(t.o);
  assert.deepEqual(json(t.settingsFile), { theme: "dark", packages: ["npm:other@1", { source: "D:/mine", skills: ["a"] }, 7, t.sPath] });
  const before = [t.settingsFile, t.markerFile, t.profileFile].map((f) => readFileSync(f, "utf8"));
  attachBundled(t.o);
  assert.deepEqual([t.settingsFile, t.markerFile, t.profileFile].map((f) => readFileSync(f, "utf8")), before);
});

test("piExtensions는 한 번만 켬: 관리자가 끄면 다시 켜지 않고, 껐다 켜도 그대로", () => {
  const t = setup();
  attachBundled(t.o);
  writeFileSync(t.profileFile, JSON.stringify({ free: true, piExtensions: false }));
  attachBundled(t.o);
  setBundledOn(t.o, "pi-subagents", false);
  setBundledOn(t.o, "pi-subagents", true);
  assert.deepEqual(json(t.profileFile), { free: true, piExtensions: false });
  assert.deepEqual(json(t.settingsFile).packages, [t.sPath, t.pPath]);
});

test("붙은 것이 하나도 없으면(파일이 없음) piExtensions를 켜지 않음", () => {
  const t = setup({ sp: false, sub: false, profile: { free: true, piExtensions: false } });
  attachBundled(t.o);
  assert.deepEqual(json(t.profileFile), { free: true, piExtensions: false });
  assert.equal(json(t.markerFile).piExtensionsSet, false);
  assert.throws(() => readFileSync(t.settingsFile));
});

test("끄면 앱이 쓴 항목만 빼고, 표식에 끔이 남아 다시 넣지 않음", () => {
  const t = setup();
  put(t.settingsFile, JSON.stringify({ packages: ["D:/mine"] }));
  attachBundled(t.o);
  setBundledOn(t.o, "pi-subagents", true);
  setBundledOn(t.o, "superpowers", false);
  attachBundled(t.o);
  assert.deepEqual(json(t.settingsFile).packages, ["D:/mine", t.pPath]);
  assert.deepEqual(json(t.markerFile).packages.superpowers, { path: null, on: false });
  assert.deepEqual(bundledState(t.o).map((s: any) => [s.name, s.on]), [["superpowers", false], ["pi-subagents", true]]);
});

test("꺼 둔 패키지의 경로 문자열 항목은 표식에 경로가 없어도 앱 것으로 보고 뺌", () => {
  const t = setup();
  put(t.markerFile, JSON.stringify({ packages: { "pi-subagents": { path: null, on: false } }, piExtensionsSet: false }));
  put(t.settingsFile, JSON.stringify({ packages: [t.pPath] }));
  attachBundled(t.o);
  assert.deepEqual(json(t.settingsFile).packages, [t.sPath]);
});

test("표식 파일을 지우면 기본값이 적용됨: pi-subagents 문자열 항목은 빠지고 superpowers는 남음, piExtensions는 다시 한 번 켜짐", () => {
  const t = setup({ profile: { free: true, piExtensions: false } });
  put(t.settingsFile, JSON.stringify({ packages: [t.sPath, t.pPath, { source: "D:/mine", skills: ["a"] }] }));
  attachBundled(t.o);
  assert.deepEqual(json(t.settingsFile).packages, [t.sPath, { source: "D:/mine", skills: ["a"] }]);
  assert.deepEqual(json(t.markerFile), { packages: { superpowers: { path: t.sPath }, "pi-subagents": { path: null } }, piExtensionsSet: true });
  writeFileSync(t.profileFile, JSON.stringify({ free: true, piExtensions: false })); // the admin turned it off on purpose
  rmSync(t.markerFile);
  attachBundled(t.o);
  assert.equal(json(t.profileFile).piExtensions, true); // marker gone: piExtensions is turned on once more
  assert.deepEqual(json(t.settingsFile).packages, [t.sPath, { source: "D:/mine", skills: ["a"] }]);
});

test("표식이 { path: null, on: false }여도 항목은 빠지고, { path: null, on: true }를 다시 적은 뒤 on: false로 고쳐도 빠짐(superpowers도 같음)", () => {
  const t = setup();
  attachBundled(t.o); // superpowers on
  const mark = (name: string, rec: object) => { const m = json(t.markerFile); m.packages[name] = rec; writeFileSync(t.markerFile, JSON.stringify(m)); };
  mark("superpowers", { path: null, on: false });
  attachBundled(t.o);
  assert.deepEqual(json(t.settingsFile).packages, []);
  mark("superpowers", { path: null, on: true });
  attachBundled(t.o);
  mark("superpowers", { path: null, on: true }); // the "on" snippet written again while already on
  attachBundled(t.o);
  assert.deepEqual(json(t.settingsFile).packages, [t.sPath]);
  mark("superpowers", { path: null, on: false });
  attachBundled(t.o);
  assert.deepEqual(json(t.settingsFile).packages, []);
});

test("path가 없는 기록 { on: true } / { on: false }도 유효함", () => {
  const t = setup();
  put(t.markerFile, JSON.stringify({ packages: { "pi-subagents": { on: true }, superpowers: { on: false } } }));
  put(t.settingsFile, JSON.stringify({ packages: [t.sPath] }));
  attachBundled(t.o);
  assert.deepEqual(t.logs, []);
  assert.deepEqual(json(t.settingsFile).packages, [t.pPath]);
  assert.deepEqual(json(t.markerFile).packages, { superpowers: { path: null, on: false }, "pi-subagents": { path: t.pPath, on: true } });
  put(t.markerFile, JSON.stringify({ packages: { "pi-subagents": { on: false } } }));
  attachBundled(t.o);
  assert.deepEqual(json(t.settingsFile).packages, [t.sPath]);
});

test("모양이 틀린 기록은 한 줄 로그를 남기고 기록이 없는 것으로 보며, 나머지는 계속 처리함", () => {
  const t = setup();
  put(t.markerFile, JSON.stringify({ packages: { superpowers: "yes", "pi-subagents": { on: "true" } } }));
  attachBundled(t.o);
  assert.equal(t.logs.length, 2);
  assert.match(t.logs[0], /superpowers/);
  assert.deepEqual(json(t.settingsFile).packages, [t.sPath]); // defaults applied
  const u = setup();
  put(u.markerFile, JSON.stringify({ packages: { superpowers: { path: 5 } } }));
  attachBundled(u.o);
  assert.equal(u.logs.length, 1);
  assert.deepEqual(json(u.settingsFile).packages, [u.sPath]);
});

test("packages 키를 통째로 지우면 새 프로파일로 보아 다시 붙고, packages: []로 두면 사용자가 지운 것으로 보아 꺼짐", () => {
  const t = setup();
  attachBundled(t.o);
  put(t.settingsFile, JSON.stringify({ theme: "dark" })); // key deleted
  attachBundled(t.o);
  assert.deepEqual(json(t.settingsFile).packages, [t.sPath]);
  put(t.settingsFile, JSON.stringify({ theme: "dark", packages: [] })); // left empty
  attachBundled(t.o);
  assert.deepEqual(json(t.settingsFile).packages, []);
  assert.deepEqual(json(t.markerFile).packages.superpowers, { path: null, on: false });
});

test("옛 경로(설치 폴더가 바뀜, 역슬래시 표기)는 지금 경로로 바꿈", () => {
  const t = setup();
  attachBundled(t.o);
  const old = "C:\\Old Install\\resources\\bundled\\superpowers";
  put(t.settingsFile, JSON.stringify({ packages: [{ source: old, extensions: [] }] }));
  put(t.markerFile, JSON.stringify({ packages: { superpowers: { path: old }, "pi-subagents": { path: null } }, piExtensionsSet: false }));
  attachBundled(t.o);
  assert.deepEqual(json(t.settingsFile).packages, [t.sPath]);
  assert.equal(json(t.markerFile).packages.superpowers.path, t.sPath);
});

test("같은 경로를 역슬래시로 적은 항목은 같은 항목으로 보고 그대로 둠(대소문자 무시)", () => {
  const t = setup();
  const back = t.sPath.replaceAll("/", "\\").toUpperCase();
  put(t.settingsFile, JSON.stringify({ packages: [back] }));
  attachBundled(t.o);
  assert.deepEqual(json(t.settingsFile).packages, [back]);
});

test("앱이 쓴 항목을 사용자가 지웠으면 끔으로 바꾸고 다시 넣지 않음(켜면 다시 넣음)", () => {
  const t = setup();
  attachBundled(t.o);
  put(t.settingsFile, JSON.stringify({ packages: [] }));
  attachBundled(t.o);
  attachBundled(t.o);
  assert.deepEqual(json(t.settingsFile).packages, []);
  assert.deepEqual(json(t.markerFile).packages.superpowers, { path: null, on: false });
  setBundledOn(t.o, "superpowers", true);
  assert.deepEqual(json(t.settingsFile).packages, [t.sPath]);
});

test("파일이 빠진 패키지는 없음으로 보고 항목을 빼며, 켬 상태는 그대로라 파일이 돌아오면 다시 넣음", () => {
  const t = setup({ sub: false });
  setBundledOn(t.o, "pi-subagents", true);
  assert.deepEqual(json(t.settingsFile).packages, [t.sPath]);
  assert.equal(json(t.profileFile).piExtensions, true); // superpowers carries an extension too
  assert.deepEqual(bundledState(t.o).map((s: any) => [s.name, s.on, s.intact]), [["superpowers", true, true], ["pi-subagents", true, false]]);
  // superpowers loses its skill file after it was written: entry goes
  rmSync(path.join(t.bundledDir, "superpowers", "skills"), { recursive: true });
  attachBundled(t.o);
  assert.deepEqual(json(t.settingsFile).packages, []);
  assert.deepEqual(json(t.markerFile).packages.superpowers, { path: null });
  put(path.join(t.bundledDir, "superpowers", "skills", "using-superpowers", "SKILL.md"), "x");
  attachBundled(t.o);
  assert.equal(json(t.settingsFile).packages.length, 1);
});

test("pi-subagents: package.json의 pi.extensions가 가리키는 파일이 없으면 없음", () => {
  const t = setup();
  rmSync(path.join(t.pPath, "bundle", "index.js"));
  assert.equal(bundledState(t.o)[1].intact, false);
  put(path.join(t.pPath, "package.json"), "{ broken");
  assert.equal(bundledState(t.o)[1].intact, false);
  rmSync(path.join(t.bundledDir, "superpowers", ".pi"), { recursive: true }); // superpowers needs its extension file too
  assert.equal(bundledState(t.o)[0].intact, false);
});

test("pi-subagents: 잠금 파일에 적힌 패키지가 하나라도 설치돼 있지 않거나 잠금 파일이 없으면 없음", () => {
  const t = setup();
  assert.equal(bundledState(t.o)[1].intact, true);
  rmSync(path.join(t.bundledDir, "pi-subagents", "node_modules", "jsbi", "package.json"));
  assert.equal(bundledState(t.o)[1].intact, false);
  put(path.join(t.bundledDir, "pi-subagents", "node_modules", "jsbi", "package.json"), "{}");
  rmSync(path.join(t.bundledDir, "pi-subagents", "package-lock.json"));
  assert.equal(bundledState(t.o)[1].intact, false);
});

test("settings.json이 없는 새 프로파일에 표식만 남아 있으면 지워진 것으로 보지 않고 처음처럼 붙이며 piExtensions도 다시 켬", () => {
  const t = setup({ profile: { free: true, piExtensions: false } });
  put(t.markerFile, JSON.stringify({ packages: { superpowers: { path: t.sPath }, "pi-subagents": { path: t.pPath } }, piExtensionsSet: true }));
  attachBundled(t.o);
  assert.deepEqual(json(t.settingsFile).packages, [t.sPath]);
  assert.deepEqual(json(t.markerFile).packages, { superpowers: { path: t.sPath }, "pi-subagents": { path: null } });
  assert.equal(json(t.profileFile).piExtensions, true);
});

test("표식에 경로가 없던 때부터 사용자가 적어 둔 같은 경로 항목(필터가 든 객체)은 앱 것으로 기록하지 않아 끄거나 온전하지 않아도 지우지 않음", () => {
  const t = setup();
  const mine = { source: t.sPath, skills: ["a"] };
  put(t.settingsFile, JSON.stringify({ packages: [mine] }));
  attachBundled(t.o);
  assert.deepEqual(json(t.settingsFile).packages, [mine]);
  assert.equal(json(t.markerFile).packages.superpowers.path, null);
  setBundledOn(t.o, "superpowers", false);
  rmSync(path.join(t.bundledDir, "superpowers", "skills"), { recursive: true });
  attachBundled(t.o);
  assert.deepEqual(json(t.settingsFile).packages, [mine]);
});

test("droppedLines: 켬인데 온전하지 않은 패키지마다 한 줄", () => {
  const t = setup({ sub: false });
  put(t.markerFile, JSON.stringify({ packages: { "pi-subagents": { path: null, on: true } }, piExtensionsSet: false }));
  const lines = droppedLines(attachBundled(t.o));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /pi-subagents/);
  assert.deepEqual(droppedLines(null), []);
});

test("깨진 settings.json이나 표식, 모양이 다른 packages는 던지지 않고 한 줄 로그만 남기고 파일을 그대로 둠", () => {
  const cases: [string, (t: ReturnType<typeof setup>) => string][] = [
    ["settings", (t) => { put(t.settingsFile, "{ nope"); return t.settingsFile; }],
    ["settings 배열", (t) => { put(t.settingsFile, "[]"); return t.settingsFile; }],
    ["packages 객체", (t) => { put(t.settingsFile, '{"packages":{"a":1}}'); return t.settingsFile; }],
    ["표식", (t) => { put(t.markerFile, "garbage"); return t.markerFile; }],
    ["profile.json", (t) => { put(t.profileFile, "{ nope"); return t.profileFile; }],
  ];
  for (const [label, damage] of cases) {
    const t = setup();
    const file = damage(t);
    const before = readFileSync(file, "utf8");
    assert.equal(attachBundled(t.o), null, label);
    assert.equal(t.logs.length, 1, label);
    assert.equal(readFileSync(file, "utf8"), before, label);
    for (const f of [t.settingsFile, t.markerFile]) if (f !== file) assert.throws(() => readFileSync(f), label);
  }
});

test("쓰기가 막혀도(폴더 자리에 파일) 던지지 않고 로그만 남김", () => {
  const t = setup();
  put(path.join(t.profileDir, "agent"), "a file where the folder should be");
  assert.equal(attachBundled(t.o), null);
  assert.equal(t.logs.length, 1);
});

test("setBundledOn: 모르는 이름은 던짐", () => {
  assert.throws(() => setBundledOn(setup().o, "nope", true), /unknown/);
});

test("pi-subagents를 켜는 방법: 표식 파일에서 pi-subagents의 on을 true로 고치고 앱을 다시 시작하면 붙고, false로 고치면 온전해도 빠짐", () => {
  const t = setup();
  attachBundled(t.o); // first start: only superpowers; the marker holds { path: null } for pi-subagents
  assert.deepEqual(json(t.settingsFile).packages, [t.sPath]);
  assert.deepEqual(json(t.markerFile).packages["pi-subagents"], { path: null });
  const edit = (on: boolean) => { const m = json(t.markerFile); m.packages["pi-subagents"].on = on; writeFileSync(t.markerFile, JSON.stringify(m)); };
  edit(true);
  attachBundled(t.o); // next start
  assert.deepEqual(json(t.settingsFile).packages, [t.sPath, t.pPath]);
  assert.deepEqual(json(t.markerFile).packages["pi-subagents"], { path: t.pPath, on: true });
  edit(false);
  attachBundled(t.o); // files are intact, the marker says off: the entry goes
  assert.deepEqual(json(t.settingsFile).packages, [t.sPath]);
  assert.deepEqual(json(t.markerFile).packages["pi-subagents"], { path: null, on: false });
  assert.equal(bundledState(t.o)[1].intact, true);
});

test("pi-subagents를 켜는 표식 편집은 항목이 아예 없던 표식(superpowers만 있음)에도 통함", () => {
  const t = setup();
  put(t.markerFile, JSON.stringify({ packages: { superpowers: { path: t.sPath } }, piExtensionsSet: true }));
  put(t.settingsFile, JSON.stringify({ packages: [t.sPath] }));
  put(t.markerFile, JSON.stringify({ packages: { superpowers: { path: t.sPath }, "pi-subagents": { path: null, on: true } }, piExtensionsSet: true }));
  attachBundled(t.o);
  assert.deepEqual(json(t.settingsFile).packages, [t.sPath, t.pPath]);
});

test("이전 빌드에서 앱이 쓴 pi-subagents 항목이 있고 표식에 on이 없으면 빼고, on: true를 직접 적어 둔 사람은 그대로 둠", () => {
  const t = setup();
  put(t.settingsFile, JSON.stringify({ packages: [t.sPath, t.pPath] }));
  put(t.markerFile, JSON.stringify({ packages: { superpowers: { path: t.sPath }, "pi-subagents": { path: t.pPath } }, piExtensionsSet: true }));
  attachBundled(t.o);
  assert.deepEqual(json(t.settingsFile).packages, [t.sPath]);
  assert.deepEqual(json(t.markerFile).packages["pi-subagents"], { path: null });
  const u = setup();
  put(u.settingsFile, JSON.stringify({ packages: [u.sPath, u.pPath] }));
  put(u.markerFile, JSON.stringify({ packages: { superpowers: { path: u.sPath }, "pi-subagents": { path: u.pPath, on: true } }, piExtensionsSet: true }));
  attachBundled(u.o);
  assert.deepEqual(json(u.settingsFile).packages, [u.sPath, u.pPath]);
});

test("온전 검사를 통과한 파일이 깨져 있어도 표식에서 끄면 항목이 빠짐(깨진 채 켜 두면 세션이 못 뜨는 쪽의 해결책)", () => {
  const t = setup();
  setBundledOn(t.o, "pi-subagents", true);
  writeFileSync(path.join(t.pPath, "bundle", "index.js"), "this is damaged \u0000");
  assert.equal(bundledState(t.o)[1].intact, true); // the check only looks for the files
  attachBundled(t.o);
  assert.deepEqual(json(t.settingsFile).packages, [t.sPath, t.pPath]);
  const m = json(t.markerFile); m.packages["pi-subagents"].on = false; writeFileSync(t.markerFile, JSON.stringify(m));
  attachBundled(t.o);
  assert.deepEqual(json(t.settingsFile).packages, [t.sPath]);
});