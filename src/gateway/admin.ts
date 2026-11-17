import { randomUUID } from "node:crypto";
import { cp, mkdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { readJson, writeJson } from "../shared/json-file.ts";
import { assertName } from "../shared/names.ts";
import type { paths } from "../shared/paths.ts";
import { listProfiles, loadProfile, ProfileError, validateProfile } from "../shared/profile.ts";
import type { GatewayConfig } from "./http.ts";
import { validSubject } from "./http.ts";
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
  const subjectOf = (s: string) => {
    if (!validSubject(s)) throw fail(400, "invalid subject");
    return s;
  };
  const dirOf = async (name: string) => {
    assertName("profile", name);
    const dir = p.profileDir(name);
    try { await stat(dir); } catch (e) { throw missing(e) ? fail(404, `profile "${name}" not found`) : e; }
    return dir;
  };

  v1.get("/admin/users", opts(), async () => cfg.users.list());

  v1.put<{ Params: { subject: string }; Body: UserPatch }>("/admin/users/:subject", opts({
    body: { type: "object", additionalProperties: false, properties: { admin: { type: "boolean" }, profiles: { type: "array", items: str, maxItems: 200 }, canWriteBaseSession: { type: "boolean" }, disabled: { type: "boolean" } } },
  }), async (req) => {
    const subject = subjectOf(req.params.subject);
    if (subject === req.caller!.subject && (req.body.admin === false || req.body.disabled === true)) throw fail(400, "cannot remove your own admin access");
    return cfg.users.put(subject, req.body);
  });

  v1.delete<{ Params: { subject: string } }>("/admin/users/:subject", opts(), async (req, reply) => {
    const subject = subjectOf(req.params.subject);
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
    assertName("profile", name);
    const src = await dirOf(from);
    const dst = p.profileDir(name);
    try {
      await cp(src, dst, { recursive: true, errorOnExist: true, force: false });
    } catch (e: any) {
      if (e.code === "ERR_FS_CP_EEXIST") throw fail(409, `profile "${name}" already exists`);
      await rm(dst, { recursive: true, force: true }); // dst did not exist before, so this only removes our partial copy
      throw e;
    }
    return reply.code(201).send({ name });
  });

  v1.get<{ Params: { name: string } }>("/admin/profiles/:name", opts(), async (req) => {
    const dir = await dirOf(req.params.name);
    let error: string | undefined;
    await loadProfile(p, req.params.name).catch((e) => {
      if (!(e instanceof ProfileError)) throw e;
      if (e.statusCode === 404) throw e;
      error = e.message;
    });
    // models.json holds provider keys and is never read here.
    const profileJson = await readJson<unknown>(join(dir, "profile.json")).catch((e) => { if (!(e instanceof SyntaxError)) throw e; return null; });
    const systemPrompt = await readFile(join(dir, "agent", "SYSTEM.md"), "utf8").catch((e) => { if (!missing(e)) throw e; return ""; });
    return { profileJson, systemPrompt, ...(error ? { error } : {}) };
  });

  v1.put<{ Params: { name: string }; Body: { profileJson?: object; systemPrompt?: string } }>("/admin/profiles/:name", opts({
    body: { type: "object", additionalProperties: false, properties: { profileJson: { type: "object" }, systemPrompt: { type: "string" } } },
  }), async (req) => {
    const { profileJson, systemPrompt } = req.body;
    if (profileJson === undefined && systemPrompt === undefined) throw fail(400, "profileJson or systemPrompt required");
    if (systemPrompt !== undefined && Buffer.byteLength(systemPrompt) > MAX_PROMPT) throw fail(400, "systemPrompt too large");
    const dir = await dirOf(req.params.name);
    if (profileJson !== undefined) validateProfile(req.params.name, profileJson, dir); // 422 before anything is written
    if (profileJson !== undefined) await writeJson(join(dir, "profile.json"), profileJson);
    if (systemPrompt !== undefined) {
      const file = join(dir, "agent", "SYSTEM.md"), tmp = `${file}.${randomUUID()}.tmp`;
      await mkdir(join(dir, "agent"), { recursive: true });
      try { await writeFile(tmp, systemPrompt); await rename(tmp, file); } catch (e) { await unlink(tmp).catch(() => {}); throw e; }
    }
    return { ok: true };
  });
}
