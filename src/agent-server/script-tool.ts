// Pi extension: registers the run_script tool and hands each call to the agent server over Pi's RPC channel (ctx.ui.input).
// Loaded by Pi itself (pi -e <this file>) and mounted alone into containers, so it imports nothing.
const TITLE = "agent-server:run_script"; // must equal RUN_SCRIPT_TITLE in pi-adapter.ts
const FALLBACK = "script not available";

export default function (pi: any): void {
  pi.registerTool({
    name: "run_script",
    label: "run_script",
    description: "관리자가 준비한 스크립트를 서버에서 실행하고 종료 코드와 출력을 돌려준다. 시스템 지시의 [스크립트] 묶음에 있는 묶음과 파일 이름만 쓸 수 있다.",
    parameters: {
      type: "object",
      properties: {
        bundle: { type: "string", description: "스크립트 묶음 이름" },
        file: { type: "string", description: "묶음 안의 파일 이름 (예: check.sh)" },
        args: { type: "array", items: { type: "string" }, description: "스크립트에 그대로 넘길 인자. 셸을 거치지 않는다." },
      },
      required: ["bundle", "file"],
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
