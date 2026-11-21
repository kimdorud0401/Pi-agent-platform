// Pi extension: registers the code_at tool and hands each call to the agent server over Pi's RPC channel (ctx.ui.input).
// Loaded by Pi itself (pi -e <this file>) and mounted alone into containers, so it imports nothing.
const TITLE = "agent-server:code_at"; // must equal CODE_AT_TITLE in pi-adapter.ts

export default function (pi: any): void {
  pi.registerTool({
    name: "code_at",
    label: "code_at",
    description: "저장소 코드가 있는 폴더 경로를 돌려준다. 돌려받은 경로를 read, grep, find, ls로 읽는다. time이 없으면 최신 배포 코드, 있으면 그 시각에 배포 브랜치 맨 앞에 있던 커밋의 코드다.",
    parameters: {
      type: "object",
      properties: {
        repo: { type: "string", description: "저장소 이름. 시스템 지시의 [코드] 묶음에 있는 이름만 쓸 수 있다." },
        time: { type: "string", description: "시간대가 붙은 ISO 8601 (예: 2026-11-21T13:05:00+09:00). 비우면 최신 배포 코드." },
      },
      required: ["repo"],
    },
    async execute(_id: string, params: any, _signal: any, _onUpdate: any, ctx: any) {
      const answer = await ctx.ui.input(TITLE, JSON.stringify(params ?? {}));
      let r: any;
      try { r = JSON.parse(answer); } catch {}
      if (r === null || typeof r !== "object") throw new Error("repository not available");
      if (r.ok === true && typeof r.text === "string") return { content: [{ type: "text", text: r.text }], details: {} };
      throw new Error(typeof r.error === "string" && r.error ? r.error : "repository not available");
    },
  });
}
