import { randomUUID } from "node:crypto";
import { readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { readJson, withLock, writeJson } from "../shared/json-file.ts";
import { assertName } from "../shared/names.ts";
import { idOk } from "./schedules.ts";
import type { TestRunner } from "./test-runs.ts";

// 문항 묶음 (GLOSSARY): <dir>/<id>.json. Items are added, changed and removed one at a time under the file's lock, so two admins
// working on one set never overwrite each other's items.
// must: every entry needs one of its expressions in the answer. mustNot: none may be there. files: each needs a file read whose path holds it.
// No rule at all: a person marks the answers.
export type TestItem = { id: string; question: string; lot?: string; note?: string; must: string[][]; mustNot: string[]; files: string[] };
export type TestSet = { id: string; name: string; items: TestItem[]; createdAt: string; updatedAt: string };

export const MAX_SETS = 50, MAX_ITEMS = 100;

const fail = (statusCode: number, m: string) => Object.assign(new Error(m), { statusCode });
const FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/;
const isSet = (v: any, id: string): v is TestSet => v?.id === id && typeof v.name === "string" && Array.isArray(v.items);

export function testStore(dir: string) {
  const file = (id: string) => join(dir, `${id}.json`);
  // null: no such set. A file that is there but is not a set throws, so it is never taken for a missing one.
  const get = async (id: string): Promise<TestSet | null> => {
    const v = await readJson<unknown>(file(id));
    if (v !== null && !isSet(v, id)) throw new SyntaxError("not a test set");
    return v as TestSet | null;
  };
  return {
    get,
    // unreadable: the ids of files that are not a set (broken by hand), so they are not silently gone.
    async list(): Promise<{ sets: TestSet[]; unreadable: string[] }> {
      const names = await readdir(dir).catch((e) => { if (e?.code === "ENOENT") return [] as string[]; throw e; });
      const sets: TestSet[] = [], unreadable: string[] = [];
      await Promise.all(names.map(async (n) => {
        const id = FILE.exec(n)?.[1];
        if (!id) return;
        try { const s = await get(id); if (s) sets.push(s); } catch { unreadable.push(id); }
      }));
      return { sets: sets.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)), unreadable: unreadable.sort() };
    },
    create: (s: TestSet) => withLock(file(s.id), () => writeJson(file(s.id), s)),
    // Read inside the lock that remove takes too: a set deleted meanwhile is not written back (null). f may throw to write nothing.
    change: (id: string, f: (s: TestSet) => TestSet) => withLock(file(id), async () => {
      const old = await get(id);
      if (!old) return null;
      const s = { ...f(old), updatedAt: new Date().toISOString() };
      await writeJson(file(id), s);
      return s;
    }),
    remove: (id: string) => withLock(file(id), () => unlink(file(id)).then(() => true, (e) => { if (e?.code !== "ENOENT") throw e; return false; })),
  };
}
export type TestStore = ReturnType<typeof testStore>;

const oneLine = "[^\\x00-\\x1f\\x7f\\u0085\\u2028\\u2029]";
// Not blank: spaces are ignored when an answer is checked, so a blank expression would be in every answer.
const expr = { type: "string", maxLength: 200, pattern: `^${oneLine}*[^\\s\\x00-\\x1f\\x7f\\u0085]${oneLine}*$` } as const;
const nameBody = { type: "object", additionalProperties: false, required: ["name"], properties: { name: { ...expr, maxLength: 100 } } } as const;
const itemBody = {
  type: "object", additionalProperties: false, required: ["question", "must", "mustNot", "files"],
  properties: {
    question: { type: "string", maxLength: 20_000, pattern: "\\S" }, lot: { type: "string", minLength: 1, maxLength: 200 }, note: { type: "string", minLength: 1, maxLength: 2000 },
    // "|" separates the expressions of one entry on the screen, so it cannot be part of one.
    must: { type: "array", maxItems: 20, items: { type: "array", minItems: 1, maxItems: 10, items: { ...expr, not: { pattern: "\\|" } } } },
    mustNot: { type: "array", maxItems: 20, items: expr }, files: { type: "array", maxItems: 20, items: expr },
  },
} as const;
const runBody = {
  type: "object", additionalProperties: false, required: ["profiles", "repeats"],
  properties: { profiles: { type: "array", minItems: 1, maxItems: 2, uniqueItems: true, items: { type: "string", minLength: 1, maxLength: 64 } }, repeats: { type: "integer", minimum: 1, maximum: 5 }, mcpOk: { type: "boolean" } },
} as const;
const marksBody = {
  type: "object", additionalProperties: false, required: ["item", "marks"],
  properties: { item: { type: "string", minLength: 1, maxLength: 64 }, marks: { type: "array", minItems: 1, maxItems: 10, items: { type: "object", additionalProperties: false, required: ["profile", "n", "ok"], properties: { profile: { type: "integer", minimum: 0, maximum: 1 }, n: { type: "integer", minimum: 0, maximum: 4 }, ok: { type: "boolean" } } } } },
} as const;
type ItemBody = Omit<TestItem, "id">;
type SetParams = { Params: { id: string } };
type RunParams = { Params: { id: string; run: string } };
type ItemParams = { Params: { id: string; item: string } };

export function registerProfileTests(v1: FastifyInstance, o: { adminOnly: (req: FastifyRequest) => Promise<void>; store: TestStore; runner: TestRunner }): void {
  const opts = (body?: object) => ({ preValidation: o.adminOnly, ...(body ? { schema: { body } } : {}) });
  const none = () => fail(404, "test set not found"), noItem = () => fail(404, "test item not found");
  const checked = (req: FastifyRequest, id: string) => { if (!idOk(id)) throw none(); req.audit = { target: id }; return id; };
  const store = async <T>(req: FastifyRequest, w: () => Promise<T>): Promise<T> => {
    try { return await w(); } catch (e: any) {
      if (e instanceof SyntaxError) throw fail(500, "test set file is broken");
      if (!["EACCES", "EPERM", "EROFS"].includes(e?.code)) throw e;
      req.log.error(`profile test store failed (${e.code})`); // the code only: the message holds the path
      throw fail(500, "profile test store is not accessible");
    }
  };
  const change = async (req: FastifyRequest, id: string, f: (s: TestSet) => TestSet) => {
    checked(req, id);
    const s = await store(req, () => o.store.change(id, f));
    if (!s) throw none();
    return s;
  };
  // A run of this set, going on or ended; the id becomes a file name.
  const runOf = (req: FastifyRequest<RunParams>) => { const id = checked(req, req.params.id); if (!idOk(req.params.run)) throw fail(404, "test run not found"); return [id, req.params.run] as const; };
  const lotOk = (b: ItemBody) => { if (b.lot !== undefined) assertName("lot", b.lot); };

  v1.get("/admin/profile-tests", opts(), async (req) => {
    const { sets, unreadable } = await store(req, () => o.store.list());
    return { sets: sets.map(({ items, ...s }) => ({ ...s, items: items.length })), unreadable };
  });

  v1.post<{ Body: { name: string } }>("/admin/profile-tests", opts(nameBody), async (req, reply) => {
    // shortcut: two admins creating the 50th at once can both pass; admin only, low rate.
    const { sets, unreadable } = await store(req, () => o.store.list());
    if (sets.length + unreadable.length >= MAX_SETS) throw fail(422, `at most ${MAX_SETS} test sets`);
    const t = new Date().toISOString(), s: TestSet = { id: randomUUID(), name: req.body.name, items: [], createdAt: t, updatedAt: t };
    req.audit = { target: s.id };
    await store(req, () => o.store.create(s));
    return reply.code(201).send(s);
  });

  v1.get<SetParams>("/admin/profile-tests/:id", opts(), async (req) => {
    const id = checked(req, req.params.id), s = await store(req, () => o.store.get(id));
    if (!s) throw none();
    return s;
  });

  v1.put<SetParams & { Body: { name: string } }>("/admin/profile-tests/:id", opts(nameBody), async (req) =>
    change(req, req.params.id, (s) => ({ ...s, name: req.body.name })));

  v1.delete<SetParams>("/admin/profile-tests/:id", opts(), async (req, reply) => {
    const id = checked(req, req.params.id);
    if (await store(req, () => o.runner.isRunning(id))) throw fail(409, "test set is running");
    if (!(await store(req, () => o.store.remove(id)))) throw none();
    await store(req, () => o.runner.forget(id));
    return reply.code(204).send();
  });

  v1.post<SetParams & { Body: ItemBody }>("/admin/profile-tests/:id/items", opts(itemBody), async (req, reply) => {
    lotOk(req.body);
    const item: TestItem = { id: randomUUID(), ...req.body };
    await change(req, req.params.id, (s) => {
      if (s.items.length >= MAX_ITEMS) throw fail(422, `at most ${MAX_ITEMS} items in a test set`);
      return { ...s, items: [...s.items, item] };
    });
    return reply.code(201).send(item);
  });

  v1.put<ItemParams & { Body: ItemBody }>("/admin/profile-tests/:id/items/:item", opts(itemBody), async (req) => {
    lotOk(req.body);
    const item: TestItem = { id: req.params.item, ...req.body };
    await change(req, req.params.id, (s) => {
      if (!s.items.some((i) => i.id === item.id)) throw noItem();
      return { ...s, items: s.items.map((i) => (i.id === item.id ? item : i)) };
    });
    return item;
  });

  v1.delete<ItemParams>("/admin/profile-tests/:id/items/:item", opts(), async (req, reply) => {
    await change(req, req.params.id, (s) => {
      const items = s.items.filter((i) => i.id !== req.params.item);
      if (items.length === s.items.length) throw noItem();
      return { ...s, items };
    });
    return reply.code(204).send();
  });

  // Which profiles a run may use: error says why not, mcp that the admin has to confirm.
  v1.get("/admin/profile-tests/profiles", opts(), async () => o.runner.profiles());

  v1.get<SetParams>("/admin/profile-tests/:id/runs", opts(), async (req) => {
    const id = checked(req, req.params.id);
    return store(req, () => o.runner.list(id));
  });

  v1.post<SetParams & { Body: { profiles: string[]; repeats: number; mcpOk?: boolean } }>("/admin/profile-tests/:id/runs", opts(runBody), async (req, reply) => {
    const id = checked(req, req.params.id), s = await store(req, () => o.store.get(id));
    if (!s) throw none();
    for (const n of req.body.profiles) assertName("profile", n);
    return reply.code(202).send(await store(req, () => o.runner.start(s, req.body, req.caller!.subject)));
  });

  v1.get<RunParams>("/admin/profile-tests/:id/runs/:run", opts(), async (req) => {
    const [id, run] = runOf(req), r = await store(req, () => o.runner.read(id, run));
    if (!r) throw fail(404, "test run not found");
    return r;
  });

  v1.put<RunParams & { Body: { item: string; marks: { profile: number; n: number; ok: boolean }[] } }>("/admin/profile-tests/:id/runs/:run/marks", opts(marksBody), async (req) => {
    const [id, run] = runOf(req);
    // Outside mark's lock on the run: an unknown run must not leave a lock folder behind.
    if (!(await store(req, () => o.runner.read(id, run))) || !(await store(req, () => o.runner.mark(id, run, req.body, req.caller!.subject)))) throw fail(404, "test run not found");
    return store(req, () => o.runner.read(id, run));
  });

  v1.post<RunParams>("/admin/profile-tests/:id/runs/:run/stop", opts(), async (req, reply) => {
    const [id, run] = runOf(req);
    if (!(await store(req, () => o.runner.stop(id, run)))) throw fail(409, "test run is not running");
    return reply.code(202).send({ stopping: true });
  });
}
