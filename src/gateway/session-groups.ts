import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { readFile } from "node:fs/promises";
import { withLock, writeJson } from "../shared/json-file.ts";
import { assertName } from "../shared/names.ts";
import { fail, profileOk, schemas, str } from "./ops.ts";

// 세션 묶음 (GLOSSARY): one file per user and profile, <dir>/<profile>/<sha256 of the subject>.json. The subject may hold any
// character but control ones, so it never becomes a path segment itself; owner keeps it readable.
export type SessionGroup = { id: string; name: string; workspace?: string };
type GroupFile = { owner: string; groups: SessionGroup[] };
type GroupInput = { name: string; workspace?: string };

export const MAX_GROUPS = 50, GROUP_NAME_MAX = 60;
const NAME_BAD = /[\x00-\x1f\x7f-\x9f]/; // C0, DEL and C1 controls
export const BROKEN_MSG = "session group file is broken; an operator must fix or remove it";
export const UNREADABLE_MSG = "session group store is not readable";
const isStr = (x: unknown) => typeof x === "string";
const isGroup = (g: any) => !!g && typeof g === "object" && isStr(g.id) && isStr(g.name) && (g.workspace === undefined || isStr(g.workspace));

// The name as stored: trimmed, 1 to 60 characters, no control characters.
const cleanName = (raw: string) => {
  const name = raw.trim();
  if (!name || name.length > GROUP_NAME_MAX || NAME_BAD.test(name)) throw fail(400, `session group name must be 1 to ${GROUP_NAME_MAX} characters without control characters`);
  return name;
};
const groupOf = (id: string, b: GroupInput): SessionGroup => ({ id, name: cleanName(b.name), ...(b.workspace ? { workspace: b.workspace } : {}) });

// log gets the file path only, never what the file holds or a parse message.
export function groupStore(dir: string, log: (m: string) => void = () => {}) {
  const file = (profile: string, subject: string) => join(dir, profile, `${createHash("sha256").update(subject).digest("hex")}.json`);
  // A missing file is an empty list. A file that is not JSON, has another shape or belongs to another owner is never used and never
  // overwritten: every read of it fails with the same 422 until an operator fixes or removes it.
  const list = async (profile: string, subject: string): Promise<SessionGroup[]> => {
    const path = file(profile, subject);
    let text: string;
    try { text = await readFile(path, "utf8"); } catch (e: any) {
      if (e?.code === "ENOENT") return [];
      if (e?.code === "EACCES" || e?.code === "EPERM") { log(`session group file cannot be read (${e.code}): ${path}`); throw fail(500, UNREADABLE_MSG); }
      throw e;
    }
    let f: any;
    try { f = JSON.parse(text); } catch { /* the parse message may quote the content */ }
    if (!f || typeof f !== "object" || f.owner !== subject || !Array.isArray(f.groups) || !f.groups.every(isGroup)) {
      log(`session group file is broken: ${path}`);
      throw fail(422, BROKEN_MSG);
    }
    return (f as GroupFile).groups;
  };
  // One read-modify-write under the lock: the count and the name check see every other gateway's write.
  const change = <T>(profile: string, subject: string, f: (groups: SessionGroup[]) => T) => withLock(file(profile, subject), async () => {
    const groups = [...(await list(profile, subject))];
    const out = f(groups);
    await writeJson(file(profile, subject), { owner: subject, groups } satisfies GroupFile);
    return out;
  });
  const taken = (groups: SessionGroup[], g: SessionGroup) => {
    if (groups.some((x) => x.id !== g.id && x.name === g.name)) throw fail(409, "session group name already exists");
  };
  return {
    list,
    find: async (profile: string, subject: string, id: string) => (await list(profile, subject)).find((g) => g.id === id) ?? null,
    create: (profile: string, subject: string, b: GroupInput) => {
      const g = groupOf(randomUUID(), b);
      return change(profile, subject, (groups) => {
        if (groups.length >= MAX_GROUPS) throw fail(422, `at most ${MAX_GROUPS} session groups per profile`);
        taken(groups, g);
        groups.push(g);
        return g;
      });
    },
    // Replaces the whole group: a body without workspace removes it.
    update: (profile: string, subject: string, id: string, b: GroupInput) => {
      const g = groupOf(id, b);
      return change(profile, subject, (groups) => {
        const i = groups.findIndex((x) => x.id === id);
        if (i < 0) throw fail(404, "session group not found");
        taken(groups, g);
        groups[i] = g;
        return g;
      });
    },
    // The sessions keep the id; a list shows a session whose group is gone as ungrouped.
    remove: (profile: string, subject: string, id: string) => change(profile, subject, (groups) => {
      const i = groups.findIndex((x) => x.id === id);
      if (i < 0) throw fail(404, "session group not found");
      groups.splice(i, 1);
    }),
  };
}
export type GroupStore = ReturnType<typeof groupStore>;

const groupBody = {
  type: "object", additionalProperties: false, required: ["name"],
  properties: { name: str, workspace: schemas.create.properties.workspace }, // the same workspace limits as POST /v1/sessions
} as const;
type Params = { Params: { profile: string; id: string } };

export function registerSessionGroups(v1: FastifyInstance, store: GroupStore, noCoerce: (req: FastifyRequest) => Promise<void>): void {
  // The caller's own groups of a profile they may use; profile and id reach the request log only after their checks.
  const scope = (req: FastifyRequest, profile: string) => {
    assertName("profile", profile);
    profileOk(req.caller!, profile);
    req.audit = { profile };
    return req.caller!.subject;
  };
  // The gateway account cannot create folders under <NFS>/agent/: a missing or unwritable session-groups/ is an operator's fix.
  const write = async <T>(req: FastifyRequest, w: () => Promise<T>): Promise<T> => {
    try { return await w(); } catch (e: any) {
      if (!["EACCES", "EPERM", "EROFS"].includes(e?.code)) throw e;
      req.log.error(`session group write failed (${e.code})`); // the code only: the message holds the path
      throw fail(500, "session group store is not writable");
    }
  };

  v1.get<{ Querystring: { profile: string } }>("/session-groups", { schema: { querystring: { type: "object", additionalProperties: false, required: ["profile"], properties: { profile: str } } } }, async (req) => {
    const subject = scope(req, req.query.profile);
    return { groups: await store.list(req.query.profile, subject) };
  });
  v1.post<{ Body: GroupInput & { profile: string } }>("/session-groups", { schema: { body: { ...groupBody, required: ["profile", "name"], properties: { profile: str, ...groupBody.properties } } }, preValidation: noCoerce }, async (req, reply) => {
    const { profile, ...b } = req.body;
    const subject = scope(req, profile);
    const g = await write(req, () => store.create(profile, subject, b));
    req.audit = { profile, id: g.id };
    return reply.code(201).send(g);
  });
  v1.put<Params & { Body: GroupInput }>("/session-groups/:profile/:id", { schema: { body: groupBody }, preValidation: noCoerce }, async (req) => {
    const subject = scope(req, req.params.profile);
    const g = await write(req, () => store.update(req.params.profile, subject, req.params.id, req.body));
    req.audit = { profile: req.params.profile, id: g.id };
    return g;
  });
  v1.delete<Params>("/session-groups/:profile/:id", async (req, reply) => {
    const subject = scope(req, req.params.profile);
    await write(req, () => store.remove(req.params.profile, subject, req.params.id));
    req.audit = { profile: req.params.profile, id: req.params.id };
    return reply.code(204).send();
  });
}
