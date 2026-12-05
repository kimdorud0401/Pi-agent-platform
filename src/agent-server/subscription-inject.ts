// Puts the relay's address and a dummy token into a session's run copy; the real token never reaches a file.
import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import { readJson, writeJson } from "../shared/json-file.ts";
import { subProvidersOf, type SubProviderId } from "../shared/subscription.ts";
import type { AgentAdapter, AgentHandle, StartSpec } from "./adapter.ts";
import { AgentStartError } from "./pi-adapter.ts";
import type { Relay } from "./subscription-relay.ts";

const TEN_YEARS_MS = 10 * 365 * 24 * 3_600_000;
const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);

// The copy keeps a linked agent/ folder as a link: writing the dummy token there would land in the profile's original on NFS.
export async function assertRunCopy(agentDir: string): Promise<void> {
  const [real, run] = await Promise.all([realpath(agentDir), realpath(dirname(agentDir))]);
  const rel = relative(run, real);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new AgentStartError(new Error("the profile's agent folder is a link outside the run folder; subscription models need a real folder"));
}

export async function injectSubscription(agentDir: string, ids: SubProviderId[], relay: Relay): Promise<{ baseUrl: string; release(): void }> {
  await assertRunCopy(agentDir);
  const regs: Awaited<ReturnType<Relay["register"]>>[] = [];
  const release = () => { for (const r of regs) r.release(); };
  try {
    for (const id of ids) regs.push(await relay.register(id));
    const baseUrl = regs[0]!.baseUrl;
    const modelsFile = join(agentDir, "models.json"), authFile = join(agentDir, "auth.json");
    const models = (await readJson<unknown>(modelsFile)) ?? {};
    const auth = (await readJson<unknown>(authFile)) ?? {};
    if (!isObj(models) || !isObj(auth)) throw new Error("run copy models.json or auth.json is not an object");
    const providers = isObj(models.providers) ? models.providers : {};
    ids.forEach((id) => { providers[id] = { baseUrl }; });
    await writeJson(modelsFile, { ...models, providers });
    ids.forEach((id, i) => { auth[id] = { type: "oauth", access: regs[i]!.token, refresh: "", expires: Date.now() + TEN_YEARS_MS }; });
    await writeJson(authFile, auth);
    return { baseUrl, release };
  } catch (e) { release(); throw e; }
}

export function withSubscription(adapter: AgentAdapter, relay: Relay | undefined): AgentAdapter {
  return {
    async start(spec: StartSpec): Promise<AgentHandle> {
      const refs = spec.profile.subscriptionRefs ?? [];
      const ids = subProvidersOf(refs);
      if (ids.length === 0) return adapter.start(spec); // byte-identical to before, hand-made providers.anthropic included
      if (!relay) throw new AgentStartError(new Error("subscription provider is not routed through the relay"));
      const inj = await injectSubscription(spec.agentDir, ids, relay);
      let h: AgentHandle;
      try { h = await adapter.start(spec); } catch (e) { inj.release(); throw e; }
      try {
        const list = await h.models?.();
        const ok = list !== undefined
          && refs.every((r) => list.some((m) => `${m.provider}/${m.id}` === r))
          && list.filter((m) => ids.includes(m.provider as SubProviderId)).every((m) => m.baseUrl === inj.baseUrl);
        if (!ok) throw new Error("subscription provider is not routed through the relay");
      } catch (e) {
        await h.stop(0).catch(() => {});
        inj.release();
        throw new AgentStartError(e instanceof Error ? e : new Error("subscription provider is not routed through the relay"));
      }
      h.onExit(inj.release);
      return h;
    },
  };
}
