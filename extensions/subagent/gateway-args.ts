// Gateway change to Pi's subagent example (README "이 관문에서 바꾼 것"): a child Pi keeps the parent's confinement.
// Imports nothing, so the gateway tests load it without Pi.

/**
 * Flags every child Pi gets: no extension discovery (so no subagent inside a subagent, no MCP),
 * no project-local files, the parent's --no-context-files, and the gateway's path guard.
 * Inside the gateway (AGENT_ALLOWED_ROOTS set) a missing AGENT_GUARD_PATH fails closed.
 */
export function confinementArgs(parentArgv: readonly string[], env: Record<string, string | undefined>): string[] {
  const guard = env.AGENT_GUARD_PATH;
  if (env.AGENT_ALLOWED_ROOTS !== undefined && !guard) throw new Error("subagent: AGENT_GUARD_PATH is not set, so the child could not load the path guard");
  return ["--no-extensions", "--no-mcp", "--no-approve", ...(parentArgv.includes("--no-context-files") ? ["--no-context-files"] : []), ...(guard ? ["-e", guard] : [])];
}

/** The agent's tools (all of the parent's when it names none), limited to the parent's active built-in tools. Empty means --no-tools. */
export function childTools(agentTools: readonly string[] | undefined, parentBuiltin: readonly string[]): string[] {
  return (agentTools ?? parentBuiltin).filter((t) => parentBuiltin.includes(t));
}

/** Pi's flags for a child's tool list: an empty list must disable all tools, not fall back to Pi's defaults. */
export function toolArgs(tools: readonly string[]): string[] {
  return tools.length ? ["--tools", tools.join(",")] : ["--no-tools"];
}
