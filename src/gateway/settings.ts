import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import { removeKeys, readKeys, setKeys } from "../shared/env-file.ts";
import { withLock, writeText } from "../shared/json-file.ts";
import { parseRegistry } from "../shared/registry-url.ts";
import { checkValue, GROUPS, normalizeValue, SETTINGS, settingOf, type Setting } from "../shared/settings-table.ts";
import type { AdminHelpers } from "./admin.ts";
import type { GatewayConfig } from "./http.ts";

export type SettingsView = {
  managed: boolean; restartNeeded: boolean; drains: boolean; // drains: the runner can wait for turns to end (not on Windows)
  rolledBack?: { at: string; rejected: string };
  groups: { id: string; label: string; items: (Setting & { value?: string; set?: boolean; invalid?: string })[] }[];
};

const bodySchema = {
  type: "object", additionalProperties: false, required: ["values"],
  properties: { values: { type: "object", propertyNames: { maxLength: 64 }, minProperties: 1, maxProperties: 68, additionalProperties: { type: ["string", "null"], maxLength: 200 } } },
} as const;

/** Asks the runner (over the IPC channel it opened) to restart. Needs the callback: without one a closed channel emits an unhandled 'error' on process and the gateway dies. */
export function requestRestart(): void {
  process.send!("restart-settings", undefined, {}, (e: Error | null) => { if (e) console.error("restart request failed:", e.message); });
}

// The single-node settings file, edited from the admin screen. Only "edit" keys are ever written, and a secret's value is never read out.
export function registerSettings(v1: FastifyInstance, h: AdminHelpers, s: GatewayConfig["settings"]): void {
  const managed = () => { if (!s) throw h.fail(409, "settings are not managed here"); return s; };
  const view = async (): Promise<SettingsView> => {
    const drains = process.platform !== "win32";
    if (!s) return { managed: false, restartNeeded: false, drains, groups: [] };
    const raw = await readFile(s.file), have = readKeys(raw.toString("utf8"));
    const rolled = await readFile(`${s.file}.rolledback`, "utf8").then((t) => JSON.parse(t)?.at as unknown, () => undefined);
    return {
      managed: true, drains, restartNeeded: createHash("sha256").update(raw).digest("hex") !== s.hash,
      ...(typeof rolled === "string" ? { rolledBack: { at: rolled, rejected: `${s.file}.rejected` } } : {}),
      groups: GROUPS.map((g) => ({ ...g, items: SETTINGS.filter((x) => x.group === g.id).map((x) => {
        const v = have[x.key] || undefined; // an empty value is the same as none
        if (x.kind === "secret") return { ...x, set: v !== undefined };
        // A url the gateway accepts stays valid even if the screen cannot save it (IPv6 and the like are written in the file by hand).
        const bad = x.kind === "edit" && v !== undefined && !(x.type === "url" && parseRegistry(v)) ? checkValue(x, v) : null;
        return { ...x, ...(v !== undefined ? { value: v } : {}), ...(bad ? { invalid: bad } : {}) };
      }) })),
    };
  };

  v1.get("/admin/settings", h.opts(), view);
  v1.put<{ Body: { values: Record<string, string | null> } }>("/admin/settings", h.opts({ body: bodySchema }), async (req) => {
    const f = managed().file;
    const values = Object.entries(req.body.values);
    // The trust boundary: nothing but a known "edit" key with a passing value is written, and one bad entry rejects them all.
    for (const [i, [k, v]] of values.entries()) {
      const def = settingOf(k);
      if (def?.kind !== "edit") throw h.fail(400, `${k}: 화면에서 바꿀 수 없는 항목입니다`);
      const bad = v === null ? null : checkValue(def, v);
      if (bad) throw h.fail(400, `${k}: ${bad}`);
      if (v !== null) values[i] = [k, normalizeValue(def, v)]; // the file and the audit line carry what the gateway really uses
    }
    const changes = await withLock(f, async () => {
      const text = await readFile(f, "utf8"), had = readKeys(text);
      const out = setKeys(removeKeys(text, values.filter(([, v]) => v === null).map(([k]) => k)), Object.fromEntries(values.filter(([, v]) => v !== null) as [string, string][]));
      // The line edits see physical lines, the parser sees quoted multi-line values: write only if the parser reads back exactly this change.
      const now = readKeys(out), asked = new Map(values);
      for (const k of new Set([...Object.keys(had), ...Object.keys(now), ...asked.keys()])) {
        if (now[k] !== (asked.has(k) ? asked.get(k) ?? undefined : had[k])) throw h.fail(409, "settings file cannot be edited safely here: edit it on the server");
      }
      await writeText(f, out, 0o600);
      return values.map(([k, v]) => `${k}: ${had[k] || "(기본값)"} → ${v ?? "(기본값)"}`);
    }, { noMkdir: true });
    req.audit = { target: changes.join(", ") }; // edit keys only, so no secret reaches the log
    return view();
  });
  v1.post("/admin/settings/restart", h.opts(), async (req, reply) => {
    const { restart } = managed();
    // After the reply is out: the runner takes the gateway down too. "close" also fires when the client has gone.
    reply.raw.once("close", () => { try { restart(); } catch (e) { req.log.warn(e, "restart request failed"); } });
    return reply.code(202).send({ ok: true });
  });
}
