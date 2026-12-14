// Session start time (createSessionStart(...).specFor) for three profiles: no skills, ten small skills, one 50 MiB skill.
// Each skill lies where an older gateway left it: in the skill library and as a copy in the profile's agent/skills, named in profile.json.
// No real Pi. --src points at another checkout (e.g. the base commit) so the same script measures before and after.
// Usage: node tools/bench/skill-start.mjs [--src <repo root>] [--runs 5]  ->  {"src","runs","ms":{"none","ten","big"}} (medians)
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

const { values } = parseArgs({ options: { src: { type: "string" }, runs: { type: "string", default: "5" } } });
const src = path.resolve(values.src ?? path.join(import.meta.dirname, "../.."));
const runs = Number(values.runs);
const load = (f) => import(pathToFileURL(path.join(src, f)).href);
const { createSessionStart } = await load("src/agent-server/session-start.ts");
const { loadProfile } = await load("src/shared/profile.ts");
const { paths } = await load("src/shared/paths.ts");

const root = mkdtempSync(path.join(tmpdir(), "skill-start-"));
try {
  const nfsRoot = path.join(root, "nfs"), logRoot = path.join(root, "logs");
  const p = paths(nfsRoot, logRoot);
  const md = (n) => `---\nname: ${n}\ndescription: bench skill ${n}\n---\nbody\n`;
  const put = (profile, name, files) => {
    for (const base of [path.join(p.skillLibrary, name), path.join(p.profileDir(profile), "agent", "skills", name)]) {
      for (const [f, data] of Object.entries({ "SKILL.md": md(name), ...files })) { mkdirSync(path.dirname(path.join(base, f)), { recursive: true }); writeFileSync(path.join(base, f), data); }
    }
  };
  const profile = (name, skills) => {
    mkdirSync(path.join(p.profileDir(name), "agent"), { recursive: true });
    writeFileSync(path.join(p.profileDir(name), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.8.0", model: "internal/fake", ...(skills.length ? { skills } : {}) }));
  };
  profile("none", []);
  const small = Object.fromEntries([1, 2, 3, 4].map((i) => [`ref/f${i}.txt`, Buffer.alloc(1024, 120)]));
  const ten = Array.from({ length: 10 }, (_, i) => `small-${i}`);
  for (const n of ten) put("ten", n, small);
  profile("ten", ten);
  const tenMiB = Buffer.alloc(10 * 1_048_576, 120);
  put("big", "big-skill", Object.fromEntries([1, 2, 3, 4, 5].map((i) => [`data/b${i}.bin`, tenMiB])));
  profile("big", ["big-skill"]);

  const start = createSessionStart({ nfsRoot, logRoot, localRunDir: path.join(root, "local"), extraPathRoots: [], cliPathFor: () => "x" });
  const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
  const ms = {};
  for (const name of ["none", "ten", "big"]) {
    const times = [];
    for (let i = 0; i < runs; i++) {
      const now = new Date().toISOString(), meta = { id: randomUUID(), profile: name, owner: "u", filesDir: "pi", createdAt: now, lastUsedAt: now };
      mkdirSync(path.join(p.sessionDir(name, meta.id), "pi"), { recursive: true });
      const prof = await loadProfile(p, name);
      const t0 = performance.now();
      await start.specFor(prof, meta);
      times.push(performance.now() - t0);
    }
    ms[name] = Math.round(median(times) * 10) / 10;
  }
  console.log(JSON.stringify({ src, runs, ms }));
} finally { rmSync(root, { recursive: true, force: true }); }
