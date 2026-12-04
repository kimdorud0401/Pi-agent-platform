// The MCP server form: what goes to the gateway, and which profiles change when the assignment boxes are saved.
export type StoredMcp = {
  name: string; kind: "remote" | "command"; description: string; exposure: "direct" | "codemode"; hiddenTools: string[]; timeoutSec?: number; updatedAt: string; usedBy: string[];
  url?: string; tokenHeader?: string; hasToken?: boolean; // remote
  command?: string; args?: string[]; envNames?: string[]; // command (env values never come back)
};
export type McpProfile = { name: string; pi15: boolean; container: boolean; servers: string[] };
export type McpForm = {
  name: string; kind: "remote" | "command"; url: string; tokenHeader: string; token: string; dropToken: boolean;
  command: string; args: string; env: { k: string; v: string }[]; password: string;
  description: string; exposure: "direct" | "codemode"; hidden: string; timeoutSec: string; profiles: string[];
};

export const formOf = (s: StoredMcp | null, profiles: McpProfile[]): McpForm => ({
  name: s?.name ?? "", kind: s?.kind ?? "remote", url: s?.url ?? "", tokenHeader: s?.tokenHeader ?? "Authorization", token: "", dropToken: false,
  command: s?.command ?? "", args: (s?.args ?? []).join("\n"), env: (s?.envNames ?? []).map((k) => ({ k, v: "" })), password: "",
  description: s?.description ?? "", exposure: s?.exposure ?? "direct", hidden: (s?.hiddenTools ?? []).join(", "), timeoutSec: s?.timeoutSec ? String(s.timeoutSec) : "",
  profiles: s ? profiles.filter((p) => p.servers.includes(s.name)).map((p) => p.name) : [],
});
export const hiddenOf = (t: string) => [...new Set(t.split(",").map((x) => x.trim()).filter(Boolean))];
// The server's own fields, without the assignment and the password: an assignment-only change does not save the server again.
export const serverPart = (f: McpForm) => JSON.stringify({ ...f, profiles: null, password: "" });

// Always the whole form: an unchanged save re-runs the profile rewrites after a partial failure.
export function bodyOf(f: McpForm, stored: StoredMcp | null): Record<string, unknown> {
  const t = f.timeoutSec.trim();
  const common = { description: f.description.trim(), exposure: f.exposure, hiddenTools: hiddenOf(f.hidden), ...(t ? { timeoutSec: Number(t) } : stored?.timeoutSec ? { timeoutSec: null } : {}) };
  if (f.kind === "command")
    // One argument per line; an env row without a name is dropped, an empty value keeps what is stored.
    return { command: f.command.trim(), args: f.args.split(/\r?\n/).map((a) => a.trim()).filter(Boolean), env: Object.fromEntries(f.env.filter((e) => e.k.trim()).map((e) => [e.k.trim(), e.v])), password: f.password, ...common };
  return { url: f.url.trim(), tokenHeader: f.tokenHeader.trim() || "Authorization", ...(f.token ? { token: f.token } : f.dropToken ? { token: null } : {}), ...common };
}

// One { profile, servers } per profile whose box changed: the profile's whole new selection, as PUT /v1/admin/profiles/:name/mcp takes it.
export const assignChanges = (profiles: McpProfile[], name: string, picked: string[]): { profile: string; servers: string[] }[] =>
  profiles.filter((p) => p.servers.includes(name) !== picked.includes(p.name))
    .map((p) => ({ profile: p.name, servers: picked.includes(p.name) ? [...p.servers, name] : p.servers.filter((s) => s !== name) }));
