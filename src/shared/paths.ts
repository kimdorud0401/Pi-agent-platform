import { join } from "node:path";

export function paths(nfsRoot: string, logRoot: string) {
  const root = join(nfsRoot, "agent");
  const profilesRoot = join(root, "profiles");
  const sessionsBase = join(root, "sessions");
  const sessionsRoot = (profile: string) => join(sessionsBase, profile);
  return {
    runtime: (agent: string, version: string) => join(root, "runtime", agent, version),
    profileDir: (profile: string) => join(profilesRoot, profile),
    profilesRoot,
    sessionDir: (profile: string, id: string) => join(sessionsRoot(profile), id),
    sessionsBase,
    sessionsRoot,
    serversDir: join(root, "servers"),
    authDir: join(root, "auth"),
    auditDir: join(root, "audit"),
    feedbackDir: join(root, "feedback"),
    usageDir: join(root, "usage"),
    skillLibrary: join(root, "skill-library"),
    systemsFile: join(root, "systems.json"),
    codeRoot: join(root, "code"),
    lotsRoot: join(root, "lots"),
    registryDir: join(root, "registry"), // own folder: the gateway account may write here but not in agent/
    libraryFile: join(root, "registry", "library.json"),
    libraryRoot: join(root, "library"),
    logRoot,
    lotOut: (lot: string) => join(root, "lots", lot),
    lotLogs: (lot: string) => join(logRoot, lot),
  };
}
