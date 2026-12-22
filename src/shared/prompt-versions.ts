// One number per fixed prompt text the platform writes itself (not a profile's SYSTEM.md, not a skill).
// When a text or the way it is rendered changes: raise its number here in the same commit, then run `npm run prompts:record`.
// test/shared/prompt-fingerprints.test.ts fails on a text that changed without both, so no prompt edit goes in unnoticed.
export const PROMPT_VERSIONS = {
  lot: 1, // [lot 자료] (session-start.ts)
  library: 1, // [자료 라이브러리] (session-start.ts)
  code: 1, // [코드] (session-start.ts)
  script: 1, // [스크립트] (scripts.ts)
  extraPaths: 1, // [추가 경로] (session-start.ts)
  material: 1, // [자료와 도구] (session-start.ts)
  delegate: 1, // [일 나눠 맡기기] (orchestration.ts)
  task: 1, // [맡은 태스크] (orchestration.ts)
  tools: 1, // what the ask_user, delegate, run_script, code_at and code_pr tools say of themselves, and the notes of a card's answer
  review: 1, // the review request (review-bridge/review-text.ts)
  wiki: 1, // the wiki run's rules, default guides and steps (log-structurer/wiki.ts)
} as const;
export type PromptName = keyof typeof PROMPT_VERSIONS;

// One number for all texts a chat session can carry, so sessions with different blocks (a lot, a library) still count as one version.
// Numbers are only ever raised and texts added, so the sum grows with every change. review and wiki never reach a rated answer.
export const PLATFORM_PROMPTS: number = Object.entries(PROMPT_VERSIONS).reduce((n, [k, v]) => (k === "review" || k === "wiki" ? n : n + v), 0);

// "lot@1;material@1": which texts, at which version, in the order given.
export const promptTag = (names: readonly PromptName[]): string => names.map((n) => `${n}@${PROMPT_VERSIONS[n]}`).join(";");
