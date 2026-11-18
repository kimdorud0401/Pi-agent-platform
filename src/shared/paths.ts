import { join } from "node:path";

export function paths(nfsRoot: string, logRoot: string) {
  const root = join(nfsRoot, "agent");
  const profilesRoot = join(root, "profiles");
  const sessionsRoot = (profile: string) => join(root, "sessions", profile);
  return {
    runtime: (agent: string, version: string) => join(root, "runtime", agent, version),
    profileDir: (profile: string) => join(profilesRoot, profile),
    profilesRoot,
    sessionDir: (profile: string, id: string) => join(sessionsRoot(profile), id),
    sessionsRoot,
    serversDir: join(root, "servers"),
    authDir: join(root, "auth"),
    auditDir: join(root, "audit"),
    usageDir: join(root, "usage"),
    skillLibrary: join(root, "skill-library"),
    systemsFile: join(root, "systems.json"),
    lotsRoot: join(root, "lots"),
    logRoot,
    lotOut: (lot: string) => join(root, "lots", lot),
    lotLogs: (lot: string) => join(logRoot, lot),
  };
}
