// Pi extension: registers the delegate tool and hands each call to the agent server over Pi's RPC channel (ctx.ui.input).
// Loaded by Pi itself (pi -e <this file>), so it imports nothing. Only a free profile's parentless session gets it (ALLOW_ORCHESTRATION=1).
const TITLE = "agent-server:delegate"; // must equal DELEGATE_TITLE in pi-adapter.ts
const FALLBACK = "delegate not available";

export default function (pi: any): void {
  pi.registerTool({
    name: "delegate",
    label: "delegate",
    description: "태스크 여러 개를 같은 프로파일의 새 세션들에 맡기고, 모두 끝나면 태스크마다 상태와 마지막 답을 돌려준다(긴 답은 앞부분만). 맡긴 세션들은 같은 작업 폴더에서 동시에 돈다. 시스템 지시의 [일 나눠 맡기기]를 따른다.",
    parameters: {
      type: "object",
      properties: {
        tasks: {
          type: "array", minItems: 1,
          items: {
            type: "object",
            properties: {
              title: { type: "string", description: "태스크 제목 (짧게). 맡은 세션의 이름이 된다." },
              prompt: { type: "string", description: "맡은 세션에 보낼 글. 그 세션은 이 글만 읽고 일하므로 필요한 배경, 파일 경로, 끝났을 때 답할 내용을 모두 적는다." },
            },
            required: ["title", "prompt"],
          },
        },
      },
      required: ["tasks"],
    },
    async execute(_id: string, params: any, _signal: any, _onUpdate: any, ctx: any) {
      const answer = await ctx.ui.input(TITLE, JSON.stringify(params ?? {}));
      let r: any;
      try { r = JSON.parse(answer); } catch {}
      if (r === null || typeof r !== "object") throw new Error(FALLBACK);
      if (r.ok === true && typeof r.text === "string") return { content: [{ type: "text", text: r.text }], details: {} };
      throw new Error(typeof r.error === "string" && r.error ? r.error : FALLBACK);
    },
  });
}
