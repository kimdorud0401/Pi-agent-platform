// Pi extension: registers the ask_user tool (confirmation cards) and hands each call to the agent server over Pi's RPC channel (ctx.ui.input).
// Loaded by Pi itself (pi -e <this file>) and mounted alone into containers, so it imports nothing.
const TITLE = "agent-server:ask_user"; // must equal ASK_TITLE in pi-adapter.ts
const TURN_TITLE = "agent-server:ask_user_turn"; // must equal ASK_TURN_TITLE in pi-adapter.ts
const FALLBACK = "confirmation card not available";

export default function (pi: any): void {
  pi.registerTool({
    name: "ask_user",
    label: "ask_user",
    description: "사용자에게 카드로 묻고 답을 기다린다. kind \"question\"은 질문 1~4개를 선택지(2~5개)로 묻는 질문 카드이고(사용자는 선택지 대신 직접 입력할 수도 있다), kind \"approval\"은 하려는 일 하나를 제목과 \"이름: 값\" 줄로 요약해 승인·거절을 받는 승인 카드다. 한 번에 카드 하나만 띄운다. 결과는 JSON의 outcome으로 온다: answered, approved, rejected, no_answer.\n"
      + "규칙: (1) 결과를 바꾸고 대화나 파일에서 찾을 수 없는 것만 묻는다. (2) 이미 정해진 것은 다시 묻지 않는다. (3) 스스로 정한 중요한 선택은 묻지 않고 한 줄 근거와 함께 밝힌다. (4) 되돌리기 어려운 일(지우기, 바깥으로 보내기, 덮어쓰기) 앞에서는 승인 카드를 띄운다. 사용자가 바로 그 일을 이미 시켰으면 띄우지 않는다. (5) 승인받은 것이 바뀌면(대상, 범위) 달라진 점을 보여 주고 다시 묻는다. (6) rejected나 no_answer면 추측으로 진행하지 않는다. (7) 질문 카드에서 추천하는 선택지가 있으면 첫째에 두고, 무엇을 왜 추천하는지 질문 글에 짧게 적는다.",
    // Pi puts these flat into its rules list, so every line names the tool.
    promptGuidelines: [
      "ask_user는 결과를 바꾸고 대화나 파일에서 찾을 수 없는 것을 물을 때만 쓴다.",
      "이미 정해진 것은 ask_user로 다시 묻지 않는다.",
      "스스로 정한 중요한 선택은 ask_user로 묻지 않고 한 줄 근거와 함께 밝힌다.",
      "되돌리기 어려운 일(지우기, 바깥으로 보내기, 덮어쓰기) 앞에서는 ask_user로 승인 카드를 띄운다. 사용자가 바로 그 일을 이미 시켰으면 띄우지 않는다.",
      "ask_user로 승인받은 것이 바뀌면(대상, 범위) 달라진 점을 보여 주고 ask_user로 다시 묻는다.",
      "ask_user의 결과가 rejected나 no_answer면 추측으로 진행하지 않는다.",
      "ask_user의 질문 카드에서 추천하는 선택지가 있으면 첫째에 두고, 무엇을 왜 추천하는지 질문 글에 짧게 적는다.",
    ],
    // Types only: the limits are the agent server's (its errors name them), and a schema Pi enforces would answer in its own words.
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", description: "\"question\"(질문 카드) 또는 \"approval\"(승인 카드)" },
        questions: {
          type: "array", description: "질문 카드: 질문 1~4개",
          items: {
            type: "object",
            properties: {
              question: { type: "string", description: "질문 (300자까지, 한 줄)" },
              options: { type: "array", items: { type: "string" }, description: "선택지 2~5개 (각 100자까지, 서로 다르게)" },
              multiple: { type: "boolean", description: "여럿 고르기. 없으면 하나 고르기" },
            },
          },
        },
        title: { type: "string", description: "승인 카드: 하려는 일 한 줄 (120자까지)" },
        rows: {
          type: "array", description: "승인 카드: \"이름: 값\" 줄 8개까지",
          items: { type: "object", properties: { name: { type: "string", description: "40자까지" }, value: { type: "string", description: "200자까지" } } },
        },
        note: { type: "string", description: "승인 카드: 짧은 메모 한 줄 (200자까지, 선택)" },
      },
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
  // Each run asks the server whether its client takes cards; the tool (and its rules) is on only then. Any failure leaves the set
  // as it is: the server still answers a call in a turn without cards with an error.
  pi.on("before_agent_start", async (_event: any, ctx: any) => {
    try {
      const answer = await ctx.ui.input(TURN_TITLE, "{}");
      let r: any;
      try { r = JSON.parse(answer); } catch {}
      const on = r?.ok === true && r.text === "on";
      const active: string[] = pi.getActiveTools();
      if (active.includes("ask_user") !== on) pi.setActiveTools(on ? [...active, "ask_user"] : active.filter((t) => t !== "ask_user"));
    } catch {}
  });
}
