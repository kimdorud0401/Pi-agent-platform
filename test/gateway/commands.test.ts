import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { addProfile, mkEnv } from "./env.ts";

const U = "/v1/profiles/m/commands";
const skill = (n: string) => `---\nname: ${n}\ndescription: Does ${n}\n---\nbody`;

test("명령 목록: 템플릿+스킬(본문 없음), 잘못된 스킬·심볼릭 링크 제외, 권한·버전", async (t) => {
  const e = await mkEnv();
  addProfile(e, "m", { runtimeVersion: "1.5.2" });
  const ag = path.join(e.p.profileDir("m"), "agent");
  mkdirSync(path.join(ag, "prompts"), { recursive: true });
  writeFileSync(path.join(ag, "prompts", "hi.md"), "---\ndescription: Say hi\n---\nSecret body");
  for (const n of ["good", "bad"]) mkdirSync(path.join(ag, "skills", n), { recursive: true });
  writeFileSync(path.join(ag, "skills", "good", "SKILL.md"), skill("good"));
  writeFileSync(path.join(ag, "skills", "bad", "SKILL.md"), "no front matter");
  let linked = true;
  try {
    symlinkSync(path.join(ag, "skills", "good"), path.join(ag, "skills", "link"), "junction");
    symlinkSync(path.join(ag, "prompts", "hi.md"), path.join(ag, "prompts", "ln.md"));
  } catch { linked = false; t.diagnostic("symlink not permitted: link case skipped"); }
  const r = await e.call("GET", U, e.k.admin);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, [{ name: "hi", description: "Say hi", kind: "prompt" }, { name: "skill:good", description: "Does good", kind: "skill" }], linked ? "links excluded" : "");
  assert.equal((await e.call("GET", "/v1/profiles/p2/commands", e.k.alice)).status, 403);
  addProfile(e, "old", { runtimeVersion: "1.4.0" });
  assert.deepEqual((await e.call("GET", "/v1/profiles/old/commands", e.k.admin)).json, []);
});
