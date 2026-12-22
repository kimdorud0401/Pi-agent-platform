import { join, resolve } from "node:path";

// LOT_WIKI_ROOT / LIBRARY_WIKI_ROOT: where each item's output folder (state.json and wiki/) lives. Unset: inside <nfs>/agent, as before.
// Read from the environment here instead of being passed in: every service builds these paths through this one function,
// so the structurer (writer) and the agent server and gateway (readers) cannot disagree. Each main checks the values at start (wiki-roots.ts).
const outRoot = (name: string, dflt: string) => { const v = process.env[name]?.trim(); return v ? resolve(v) : dflt; };

export function paths(nfsRoot: string, logRoot: string) {
  const root = join(nfsRoot, "agent");
  const profilesRoot = join(root, "profiles");
  const sessionsBase = join(root, "sessions");
  const sessionsRoot = (profile: string) => join(sessionsBase, profile);
  const lotsDefault = join(root, "lots"), libraryDefault = join(root, "library");
  const lotsRoot = outRoot("LOT_WIKI_ROOT", lotsDefault), libraryRoot = outRoot("LIBRARY_WIKI_ROOT", libraryDefault);
  return {
    runtime: (agent: string, version: string) => join(root, "runtime", agent, version),
    profileDir: (profile: string) => join(profilesRoot, profile),
    profilesRoot,
    sessionDir: (profile: string, id: string) => join(sessionsRoot(profile), id),
    sessionsBase,
    sessionsRoot,
    serversDir: join(root, "servers"),
    // ":" in host:port names an alternate data stream on NTFS, so the file name uses "_"; the gateway reads addr from the content.
    serverFile: (serverId: string) => join(root, "servers", `${serverId.replaceAll(":", "_")}.json`),
    authDir: join(root, "auth"),
    auditDir: join(root, "audit"),
    feedbackDir: join(root, "feedback"),
    usageDir: join(root, "usage"),
    skillLibrary: join(root, "skill-library"),
    extensionLibrary: join(root, "extension-library"), // the gateway account writes here, agent servers read
    systemsFile: join(root, "systems.json"),
    codeRoot: join(root, "code"),
    lotsRoot,
    lotsDefault,
    registryDir: join(root, "registry"), // own folder: the gateway account may write here but not in agent/
    sessionGroupsDir: join(root, "session-groups"), // 세션 묶음: <profile>/<sha256 of the subject>.json; the gateway account writes here
    profileTestsDir: join(root, "profile-tests"), // 문항 묶음: <id>.json; the gateway account writes here
    schedulesDir: join(root, "schedules"), // 예약: <id>.json (admin), <id>.state.json (gateway), <id>.lease.json.<n>; the gateway account writes here too
    libraryFile: join(root, "registry", "library.json"),
    codeReposFile: join(root, "registry", "code-repos.json"), // read by agent servers without CODE_REPOS_FILE; the gateway writes it
    reviewReposFile: join(root, "registry", "review-repos.json"), // read by the review bridge without REVIEW_REPOS_FILE; the gateway writes it
    libraryRoot,
    libraryDefault,
    logRoot,
    lotOut: (lot: string) => join(lotsRoot, lot),
    lotLogs: (lot: string) => join(logRoot, lot),
  };
}
