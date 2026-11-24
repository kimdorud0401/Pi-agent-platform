// Pi extension: registers the code_at tool (and code_pr when AGENT_CODE_PR=1) and hands each call to the agent server over Pi's RPC channel (ctx.ui.input).
// Loaded by Pi itself (pi -e <this file>) and mounted alone into containers, so it imports nothing.
const TITLE = "agent-server:code_at"; // must equal CODE_AT_TITLE in pi-adapter.ts
const PR_TITLE = "agent-server:code_pr"; // must equal CODE_PR_TITLE in pi-adapter.ts

const REPO = { type: "string", description: "저장소 이름. 시스템 지시의 [코드] 묶음에 있는 이름만 쓸 수 있다." };

function tool(name: string, title: string, fallback: string, description: string, properties: object, required: string[]) {
  return {
    name,
    label: name,
    description,
    parameters: { type: "object", properties, required },
    async execute(_id: string, params: any, _signal: any, _onUpdate: any, ctx: any) {
      const answer = await ctx.ui.input(title, JSON.stringify(params ?? {}));
      let r: any;
      try { r = JSON.parse(answer); } catch {}
      if (r === null || typeof r !== "object") throw new Error(fallback);
      if (r.ok === true && typeof r.text === "string") return { content: [{ type: "text", text: r.text }], details: {} };
      throw new Error(typeof r.error === "string" && r.error ? r.error : fallback);
    },
  };
}

export default function (pi: any): void {
  pi.registerTool(tool("code_at", TITLE, "repository not available",
    "저장소 코드가 있는 폴더 경로를 돌려준다. 돌려받은 경로를 read, grep, find, ls로 읽는다. time이 없으면 최신 배포 코드, 있으면 그 시각에 배포 브랜치 맨 앞에 있던 커밋의 코드다.",
    { repo: REPO, time: { type: "string", description: "시간대가 붙은 ISO 8601 (예: 2026-11-21T13:05:00+09:00). 비우면 최신 배포 코드." } }, ["repo"]));
  if (process.env.AGENT_CODE_PR === "1") {
    pi.registerTool(tool("code_pr", PR_TITLE, "pull request not available",
      "PR(병합 전 코드)의 폴더 경로와 변경분 파일 경로를 돌려준다. 돌려받은 경로를 read, grep, find, ls로 읽는다.",
      { repo: REPO, number: { type: "integer", minimum: 1, description: "PR 번호" }, base: { type: "string", description: "병합 대상 브랜치. 비우면 배포 브랜치." },
        head: { type: "string", description: "기대하는 PR 맨 앞 커밋(40자). 다르면 실패한다." } }, ["repo", "number"]));
  }
}
