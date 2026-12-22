// Whether this Linux node starts on the oldest system the app is for (Red Hat Enterprise Linux 8, glibc 2.28). Pure, no file access.
export const MAX_GLIBC = [2, 28];

/** The highest GLIBC_x.y a program file names (its symbol versions), as [x, y]; null when it names none. @param {Buffer} file */
export function glibcNeeded(file) {
  let max = null;
  for (const [, a, b] of file.toString("latin1").matchAll(/\0GLIBC_(\d+)\.(\d+)(?:\.\d+)?(?=\0)/g)) {
    const v = [Number(a), Number(b)];
    if (!max || v[0] > max[0] || (v[0] === max[0] && v[1] > max[1])) max = v;
  }
  return max;
}

/**
 * Why this node may not be shipped, or "" when it may.
 * @param {{ exec: string, file: Buffer, variables: Record<string, unknown> }} o `variables`: process.config.variables
 */
export function nodeProblem({ exec, file, variables }) {
  const say = (why) => `${exec} ${why}; it would not start on RHEL 8. Build with the Node archive from nodejs.org`;
  const shared = Object.keys(variables).find((k) => /^node_shared/.test(k) && String(variables[k]) === "true");
  if (shared) return say(`uses this system's own libraries (${shared})`);
  const need = glibcNeeded(file);
  if (!need) return say("names no glibc version");
  return need[0] > MAX_GLIBC[0] || (need[0] === MAX_GLIBC[0] && need[1] > MAX_GLIBC[1]) ? say(`needs glibc ${need.join(".")}, newer than ${MAX_GLIBC.join(".")}`) : "";
}
