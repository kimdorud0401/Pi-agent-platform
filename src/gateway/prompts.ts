import { lstat, mkdir, readdir, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { readJson } from "../shared/json-file.ts";
import { assertName } from "../shared/names.ts";
import type { AdminHelpers } from "./admin.ts";

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_BYTES = 100_000, MAX_FILES = 100;
// Pi's own slash commands (<PI_DOCS>/slash-commands.md, Pi 1.5.2) plus skill and mcp; re-check when the Pi runtime is updated.
const RESERVED = new Set(["settings", "model", "thinking", "scoped-models", "login", "logout", "llama", "new", "resume", "name", "session", "tree", "fork", "clone", "compact", "import", "copy", "export", "share", "bug", "trust", "mcp", "reload", "hotkeys", "changelog", "quit", "skill"]);

// Front-matter description, else the first non-empty body line, cut to 200 chars.
export function describe(text: string): string {
  const t = text.replace(/^﻿/, "").replace(/\r\n/g, "\n");
  let body = t;
  if (t.startsWith("---\n")) {
    const end = t.indexOf("\n---", 3);
    if (end >= 0) {
      const m = /^description:[ \t]*(.*)$/m.exec(t.slice(4, end));
      if (m && m[1]!.trim()) return m[1]!.trim().replace(/^(["'])(.*)\1$/, "$2").slice(0, 200);
      body = t.slice(end + 4);
    }
  }
  return (body.split("\n").find((l) => l.trim()) ?? "").trim().slice(0, 200);
}

export function registerPrompts(v1: FastifyInstance, h: AdminHelpers): void {
  const { opts, fail, dirOf, writeText, gate } = h;
  const folder = async (dir: string) => {
    const d = join(dir, "agent", "prompts");
    const l = await lstat(d).catch((e) => { if (e?.code !== "ENOENT") throw e; return null; });
    if (l && (l.isSymbolicLink() || !l.isDirectory())) throw fail(422, "prompts is not a regular folder; fix it on NFS");
    return { d, exists: !!l };
  };
  // A symlinked template may point outside the profile: refused.
  const fileOf = async (d: string, name: string) => {
    if (!NAME_RE.test(name) || RESERVED.has(name)) throw fail(400, `invalid template name "${name}"`);
    const f = join(d, `${name}.md`);
    const l = await lstat(f).catch((e) => { if (e?.code !== "ENOENT") throw e; return null; });
    if (l && (l.isSymbolicLink() || !l.isFile())) throw fail(422, `${name}.md is not a regular file; fix it on NFS`);
    return { f, exists: !!l };
  };
  const names = async (d: string) => {
    const out: string[] = [];
    for (const e of await readdir(d, { withFileTypes: true })) {
      if (!e.name.endsWith(".md")) continue;
      const n = e.name.slice(0, -3);
      if (!NAME_RE.test(n) || RESERVED.has(n)) continue; // hand-made names the screen cannot address
      if (e.isSymbolicLink()) throw fail(422, `${e.name} is a symlink; fix it on NFS`);
      if (e.isFile()) out.push(n);
    }
    return out.sort();
  };
  const note = (req: any, profile: string, id?: string) => { assertName("profile", profile); req.audit = { target: profile, ...(id ? { id } : {}) }; };

  v1.get<{ Params: { name: string } }>("/admin/profiles/:name/prompts", opts(), async (req) => {
    note(req, req.params.name);
    const dir = await dirOf(req.params.name);
    const { d, exists } = await folder(dir);
    if (!exists) return [];
    return Promise.all((await names(d)).map(async (name) => {
      const text = await readFile(join(d, `${name}.md`), "utf8");
      return { name, description: describe(text), bytes: Buffer.byteLength(text) };
    }));
  });

  v1.get<{ Params: { name: string; prompt: string } }>("/admin/profiles/:name/prompts/:prompt", opts(), async (req) => {
    note(req, req.params.name, req.params.prompt);
    const dir = await dirOf(req.params.name);
    const { d } = await folder(dir);
    const { f, exists } = await fileOf(d, req.params.prompt);
    if (!exists) throw fail(404, "template not found");
    return { name: req.params.prompt, content: await readFile(f, "utf8") };
  });

  v1.put<{ Params: { name: string; prompt: string }; Body: { content: string; create?: boolean } }>("/admin/profiles/:name/prompts/:prompt", opts({
    body: { type: "object", additionalProperties: false, required: ["content"], properties: { content: { type: "string", minLength: 1 }, create: { type: "boolean" } } },
  }), async (req) => {
    note(req, req.params.name, req.params.prompt);
    const dir = await dirOf(req.params.name);
    const { d, exists: folderThere } = await folder(dir);
    const { f, exists } = await fileOf(d, req.params.prompt);
    if (req.body.create && exists) throw fail(409, `template "${req.params.prompt}" already exists`);
    if (Buffer.byteLength(req.body.content) > MAX_BYTES) throw fail(400, "content too large");
    const pj = await readJson<any>(join(dir, "profile.json")).catch(() => null);
    gate(pj);
    if (!exists && folderThere && (await names(d)).length >= MAX_FILES) throw fail(409, `at most ${MAX_FILES} templates per profile`);
    await mkdir(d, { recursive: true });
    await writeText(f, req.body.content);
    return { ok: true };
  });

  v1.delete<{ Params: { name: string; prompt: string } }>("/admin/profiles/:name/prompts/:prompt", opts(), async (req, reply) => {
    note(req, req.params.name, req.params.prompt);
    const dir = await dirOf(req.params.name);
    const { d } = await folder(dir);
    const { f, exists } = await fileOf(d, req.params.prompt);
    gate(await readJson<any>(join(dir, "profile.json")).catch(() => null));
    if (!exists) throw fail(404, "template not found");
    await unlink(f);
    return reply.code(204).send();
  });
}
