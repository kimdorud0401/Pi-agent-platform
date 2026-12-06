// Real-Pi contract test for the extension library (needs env PI_CLI, or tools/pi-runtime via npm run test:pi): what the agent server passes with -e
// is loaded by Pi even with piExtensions off, and an extension's tool is on only when the profile's tool list names it.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { JsonlProcess } from "../../src/agent-server/jsonl-process.ts";
import { piAdapter, piArgs, piEnv } from "../../src/agent-server/pi-adapter.ts";
import { createSessionStart } from "../../src/agent-server/session-start.ts";
import { paths } from "../../src/shared/paths.ts";
import { loadProfile } from "../../src/shared/profile.ts";
import { startFakeModel } from "../fixtures/fake-model.mjs";

const T = { skip: !process.env.PI_CLI, timeout: 60000 };
const ext = (cmd: string, tool: string) => `export default function (pi) {
  pi.registerCommand("${cmd}", { description: "${cmd} from the library", handler: async () => {} });
  pi.registerTool({ name: "${tool}", label: "${tool}", description: "test tool", parameters: { type: "object", properties: {} }, async execute() { return { content: [{ type: "text", text: "ok" }], details: {} }; } });
}
`;

// A library as the gateway leaves it: file entries (.ts, .mjs), a package folder (conventional extensions/, skills/ and prompts/) under node_modules,
// and a package whose package.json pi.extensions names its entry (its extensions/ folder is then not read).
function setup(profile: object, baseUrl = "http://127.0.0.1:9/v1") { // nothing listens on port 9: get_commands never calls the model
  const root = mkdtempSync(path.join(tmpdir(), "ext-pi-"));
  const p = paths(path.join(root, "nfs"), path.join(root, "logs"));
  const put = (name: string, meta: object, files: Record<string, string>) => {
    for (const [f, t] of Object.entries({ ...files, "meta.json": JSON.stringify(meta) })) { const fp = path.join(p.extensionLibrary, name, f); mkdirSync(path.dirname(fp), { recursive: true }); writeFileSync(fp, t); }
  };
  put("file-ext", { kind: "file", file: "hello.ts", entry: "hello.ts" }, { "hello.ts": ext("lib-file-cmd", "lib_file_tool") });
  put("pkg-ext", { kind: "npm", package: "lib-pkg", version: "1.0.0", entry: "node_modules/lib-pkg" }, {
    "node_modules/lib-pkg/package.json": JSON.stringify({ name: "lib-pkg", version: "1.0.0" }),
    "node_modules/lib-pkg/extensions/index.ts": ext("lib-pkg-cmd", "lib_pkg_tool"),
    "node_modules/lib-pkg/skills/pkg-skill/SKILL.md": "---\nname: pkg-skill\ndescription: A skill the package carries\n---\nbody\n",
    "node_modules/lib-pkg/prompts/pkg-prompt.md": "---\ndescription: A prompt the package carries\n---\nSay hi.\n",
  });
  put("mjs-ext", { kind: "file", file: "hi.mjs", entry: "hi.mjs" }, { "hi.mjs": ext("lib-mjs-cmd", "lib_mjs_tool") });
  put("list-pkg", { kind: "npm", package: "list-pkg", version: "1.0.0", entry: "node_modules/list-pkg" }, {
    "node_modules/list-pkg/package.json": JSON.stringify({ name: "list-pkg", version: "1.0.0", pi: { extensions: ["./src/main.ts"] } }),
    "node_modules/list-pkg/src/main.ts": ext("lib-list-cmd", "lib_list_tool"),
    "node_modules/list-pkg/extensions/index.ts": ext("lib-list-unlisted", "lib_list_unlisted"),
  });
  mkdirSync(path.join(p.profileDir("p"), "agent"), { recursive: true });
  writeFileSync(path.join(p.profileDir("p"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.0", model: "internal/fake", piExtensions: false, piContextFiles: false, piMcp: false, extensions: ["file-ext", "pkg-ext", "mjs-ext", "list-pkg"], ...profile }));
  writeFileSync(path.join(p.profileDir("p"), "agent", "models.json"), JSON.stringify({ providers: { internal: { baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }] } } }));
  const start = createSessionStart({ nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), localRunDir: path.join(root, "local"), extraPathRoots: [], cliPathFor: () => process.env.PI_CLI ?? "" });
  const spec = async () => {
    const now = new Date().toISOString(), meta = { id: randomUUID(), profile: "p", owner: "u", filesDir: "pi" as const, createdAt: now, lastUsedAt: now };
    mkdirSync(path.join(p.sessionDir("p", meta.id), "pi"), { recursive: true });
    return start.specFor(await loadProfile(p, "p"), meta);
  };
  return { root, p, spec };
}

test("실제 Pi: 보관함의 파일 확장(.ts, .mjs)과 패키지 폴더 확장(관례 폴더, pi.extensions 목록)이 --no-extensions 에서도 get_commands에 나오고, 패키지의 스킬·프롬프트도 읽힌다", T, async () => {
  const { root, spec } = setup({});
  const s = await spec();
  assert.ok(piArgs(s).includes("--no-extensions"));
  const proc = new JsonlProcess(process.execPath, [s.cliPath, ...piArgs(s)], { cwd: s.cwd, env: piEnv(s) });
  try {
    const r = await proc.request({ type: "get_commands" });
    assert.equal(r.success, true, JSON.stringify(r));
    const got = (r.data.commands as { name: string; source: string }[]).map((c) => `${c.source}:${c.name}`);
    for (const want of ["extension:lib-file-cmd", "extension:lib-pkg-cmd", "extension:lib-mjs-cmd", "extension:lib-list-cmd", "skill:skill:pkg-skill", "prompt:pkg-prompt"]) assert.ok(got.includes(want), `${want} not in ${got.join(", ")}`);
    assert.ok(!got.includes("extension:lib-list-unlisted"), got.join(", "));
  } finally { await proc.stop(0); rmSync(root, { recursive: true, force: true }); }
});

test("실제 Pi: 확장 도구는 프로파일의 tools에 이름이 있을 때만 모델에게 보인다", T, async () => {
  const offered = async (tools: string[]) => {
    const model = await startFakeModel();
    const { root, spec } = setup({ tools, allowShellWithoutContainer: true }, model.baseUrl);
    const h = await piAdapter.start(await spec());
    try {
      await h.send("go", () => {});
      return (model.lastBody().tools ?? []).map((t: any) => t.function?.name ?? t.name) as string[];
    } finally { await h.stop(); await model.close(); rmSync(root, { recursive: true, force: true }); }
  };
  const on = await offered(["read", "lib_file_tool"]);
  assert.ok(on.includes("lib_file_tool") && !on.includes("lib_pkg_tool"), String(on));
  const off = await offered(["read"]);
  assert.ok(!off.includes("lib_file_tool") && !off.includes("lib_pkg_tool") && off.includes("read"), String(off));
});
