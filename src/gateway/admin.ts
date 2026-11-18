import { randomUUID } from "node:crypto";
import { cp, lstat, mkdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { readJson, writeJson } from "../shared/json-file.ts";
import { assertName, validSubject } from "../shared/names.ts";
import type { paths } from "../shared/paths.ts";
import { listProfiles, loadProfile, ProfileError, validateProfile } from "../shared/profile.ts";
import type { GatewayConfig } from "./http.ts";
import type { UserPatch } from "./users.ts";

const fail = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const str = { type: "string", minLength: 1, maxLength: 200 } as const;
const MAX_PROMPT = 200_000;
const missing = (e: any) => e?.code === "ENOENT";

export function registerAdmin(v1: FastifyInstance, cfg: GatewayConfig, p: ReturnType<typeof paths>): void {
  const adminOnly = async (req: FastifyRequest) => {
    if (!req.caller!.admin) throw fail(403, "admin only");
  };
  const opts = (schema?: object) => ({ preValidation: adminOnly, ...(schema ? { schema } : {}) });
  // Sets the audit target only after the value passed validation.
  const subjectOf = (req: FastifyRequest, s: string) => {
    if (!validSubject(s)) throw fail(400, "invalid subject");
    req.audit = { target: s };
    return s;
  };
  const target = (req: FastifyRequest, name: string) => {
    assertName("profile", name);
    req.audit = { target: name };
  };
  const dirOf = async (name: string) => {
    assertName("profile", name);
    const dir = p.profileDir(name);
    try { if (!(await stat(join(dir, "profile.json"))).isFile()) throw fail(404, `profile "${name}" not found`); } catch (e) { throw missing(e) ? fail(404, `profile "${name}" not found`) : e; }
    return dir;
  };

  // A symlinked SYSTEM.md may point outside the profile: neither read nor replace it.
  const systemFile = async (dir: string) => {
    const file = join(dir, "agent", "SYSTEM.md");
    const l = await lstat(file).catch((e) => { if (!missing(e)) throw e; return null; });
    if (l?.isSymbolicLink()) throw fail(422, "SYSTEM.md is a symlink; edit it on NFS");
    return file;
  };

  v1.get("/admin/users", opts(), async () => cfg.users.list());

  v1.put<{ Params: { subject: string }; Body: UserPatch }>("/admin/users/:subject", opts({
    body: { type: "object", additionalProperties: false, properties: { admin: { type: "boolean" }, profiles: { type: "array", items: str, maxItems: 200 }, canWriteBaseSession: { type: "boolean" }, disabled: { type: "boolean" }, chat: { type: "boolean" } } },
  }), async (req) => {
    const subject = subjectOf(req, req.params.subject);
    if (subject === req.caller!.subject && (req.body.admin === false || req.body.disabled === true)) throw fail(400, "cannot remove your own admin access");
    const { passwordHash: _h, ...rec } = await cfg.users.put(subject, req.body);
    return rec;
  });

  v1.put<{ Params: { subject: string }; Body: { password: string } }>("/admin/users/:subject/password", opts({
    body: { type: "object", additionalProperties: false, required: ["password"], properties: { password: { type: "string", minLength: 6, maxLength: 200 } } },
  }), async (req, reply) => {
    await cfg.users.setPassword(subjectOf(req, req.params.subject), req.body.password);
    return reply.code(204).send();
  });

  v1.delete<{ Params: { subject: string } }>("/admin/users/:subject", opts(), async (req, reply) => {
    const subject = subjectOf(req, req.params.subject);
    if (subject === req.caller!.subject) throw fail(400, "cannot remove your own admin access");
    if (!(await cfg.users.remove(subject))) throw fail(404, "user not found");
    return reply.code(204).send();
  });

  v1.get("/admin/profiles", opts(), async () =>
    Promise.all((await listProfiles(p)).map((name) => loadProfile(p, name).then(
      () => ({ name, valid: true }),
      (e) => ({ name, valid: false, error: e instanceof ProfileError ? e.message : "profile unreadable" }),
    ))));

  v1.post<{ Body: { name: string; from: string } }>("/admin/profiles", opts({
    body: { type: "object", additionalProperties: false, required: ["name", "from"], properties: { name: str, from: str } },
  }), async (req, reply) => {
    const { name, from } = req.body;
    target(req, name);
    const src = await dirOf(from);
    const dst = p.profileDir(name);
    try { await mkdir(dst); } catch (e: any) { throw e.code === "EEXIST" ? fail(409, `profile "${name}" already exists`) : e; }
    try {
      await cp(src, dst, { recursive: true, force: false });
    } catch (e) {
      await rm(dst, { recursive: true, force: true }); // we created dst just above, so it is ours to remove
      throw e;
    }
    return reply.code(201).send({ name });
  });

  v1.get<{ Params: { name: string } }>("/admin/profiles/:name", opts(), async (req) => {
    target(req, req.params.name);
    const dir = await dirOf(req.params.name);
    let error: string | undefined;
    await loadProfile(p, req.params.name).catch((e) => {
      if (!(e instanceof ProfileError)) throw e;
      if (e.statusCode === 404) throw e;
      error = e.message;
    });
    // models.json holds provider keys and is never read here.
    const profileJson = await readJson<unknown>(join(dir, "profile.json")).catch((e) => { if (!(e instanceof SyntaxError)) throw e; return null; });
    const systemPrompt = await readFile(await systemFile(dir), "utf8").catch((e) => { if (!missing(e)) throw e; return ""; });
    return { profileJson, systemPrompt, ...(error ? { error } : {}) };
  });

  v1.put<{ Params: { name: string }; Body: { profileJson?: object; systemPrompt?: string } }>("/admin/profiles/:name", opts({
    body: { type: "object", additionalProperties: false, properties: { profileJson: { type: "object" }, systemPrompt: { type: "string" } } },
  }), async (req) => {
    const { profileJson, systemPrompt } = req.body;
    if (profileJson === undefined && systemPrompt === undefined) throw fail(400, "profileJson or systemPrompt required");
    if (systemPrompt !== undefined && Buffer.byteLength(systemPrompt) > MAX_PROMPT) throw fail(400, "systemPrompt too large");
    target(req, req.params.name);
    const dir = await dirOf(req.params.name);
    if (profileJson !== undefined) validateProfile(req.params.name, profileJson, dir); // 422 before anything is written
    const sysFile = systemPrompt !== undefined ? await systemFile(dir) : ""; // refuse a symlink before writing anything
    if (profileJson !== undefined) await writeJson(join(dir, "profile.json"), profileJson);
    if (systemPrompt !== undefined) {
      const file = sysFile, tmp = `${file}.${randomUUID()}.tmp`;
      await mkdir(join(dir, "agent"), { recursive: true });
      try { await writeFile(tmp, systemPrompt); await rename(tmp, file); } catch (e) { await unlink(tmp).catch(() => {}); throw e; }
    }
    return { ok: true };
  });
}
