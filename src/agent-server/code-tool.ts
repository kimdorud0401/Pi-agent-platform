// Pi extension: registers the code_at tool and hands each call to the agent server over Pi's RPC channel (ctx.ui.input).
// Loaded by Pi itself (pi -e <this file>) and mounted alone into containers, so it imports nothing.
const TITLE = "agent-server:code_at"; // must equal CODE_AT_TITLE in pi-adapter.ts

export default function (pi: any): void {
  pi.registerTool({
    name: "code_at",
    label: "code_at",
    description: "Get a read-only folder with a git repository's code as of a point in time. Returns the folder path to read with the file tools.",
    parameters: {
      type: "object",
      properties: {
        repo: { type: "string", description: "Repository name" },
        time: { type: "string", description: "시간대가 붙은 ISO 8601. 비우면 최신 배포 코드" },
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
