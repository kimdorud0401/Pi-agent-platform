import { assertName } from "./names.ts";

export type ReviewRepo = { github: string; repo: string; profile: string; comments: "summary" | "inline" };

export const MAX_REVIEW_REPOS = 200;

// label: REVIEW_REPOS_FILE for the hand-written file, review-repos.json for the registry the admin screen writes (only it has the item cap).
export function parseReviewRepos(text: string, label = "REVIEW_REPOS_FILE"): ReviewRepo[] {
  const bad = (why: string): never => { throw new Error(`${label}: ${why}`); };
  let v: unknown;
  try { v = JSON.parse(text); } catch { return bad("not valid JSON"); }
  if (!Array.isArray(v)) return bad("must be an array");
  if (label === "review-repos.json" && v.length > MAX_REVIEW_REPOS) return bad(`at most ${MAX_REVIEW_REPOS} items`);
  const seen = new Set<string>();
  return v.map((it, i) => {
    if (typeof it !== "object" || it === null || Array.isArray(it)) return bad(`item ${i} must be an object`);
    const { github, repo, profile, comments = "summary" } = it as Record<string, unknown>;
    if (typeof github !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(github)) return bad(`item ${i}: github must be owner/repository`);
    if (typeof repo !== "string") return bad(`item ${i}: repo must be a string`);
    try { assertName("repo", repo); } catch (e: any) { return bad(`item ${i}: ${e.message}`); }
    if (typeof profile !== "string") return bad(`item ${i}: profile must be a string`);
    try { assertName("profile", profile); } catch (e: any) { return bad(`item ${i}: ${e.message}`); }
    if (comments !== "summary" && comments !== "inline") return bad(`item ${i}: comments must be "summary" or "inline"`);
    const key = github.toLowerCase();
    if (seen.has(key)) return bad(`duplicate github "${key}"`);
    seen.add(key);
    return { github, repo, profile, comments };
  });
}
