// 사용 예: 세션을 만들고 질문 하나를 보내 답을 출력한다.
//   AGENT_URL=http://localhost:8080 AGENT_KEY=<관리 화면에서 발급한 키> node examples/agent-api/chat.ts "안녕?"
// 선택: AGENT_PROFILE(비우면 첫 프로파일), AGENT_LOT(그 lot에 묶인 세션), KEEP=1(끝나도 세션을 지우지 않음)
// 터미널에 사람이 붙어 있으면 에이전트가 띄우는 확인 카드(질문·승인)에 번호나 글로 답할 수 있다.
import { createInterface } from "node:readline/promises";
import { ApiError, agentClient, type CardAnswer, type MessageRequest, type OpenCard } from "./client.ts";

const { AGENT_URL, AGENT_KEY, AGENT_PROFILE, AGENT_LOT, KEEP } = process.env;
if (!AGENT_URL || !AGENT_KEY) { console.error("AGENT_URL과 AGENT_KEY가 필요합니다"); process.exit(1); }
const message = process.argv[2] ?? "안녕? 한 줄로 자기소개 해줘.";

const api = agentClient({ url: AGENT_URL, key: AGENT_KEY });

// 사람이 터미널에 붙어 있을 때만 cards: true로 밝힌다. 밝히지 않으면 에이전트는 카드를 띄우지 않는다.
const interactive = !!process.stdin.isTTY && !!process.stderr.isTTY;
const waiting = new Map<string, AbortController>(); // 입력을 기다리는 카드 id → 입력 취소(다른 클라이언트가 답했거나 한도·중단으로 닫혔을 때)

// 카드를 보여 주고 한 줄씩 읽어 답 본문을 만든다. 서버 규칙: 하나 고르기는 선택지 하나 또는 글 하나, 여럿 고르기는 합쳐 하나 이상.
async function readAnswer(c: OpenCard, signal: AbortSignal): Promise<CardAnswer> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const ask = (q: string) => rl.question(q, { signal });
  try {
    console.error(`\n[${c.kind === "question" ? "질문 카드" : "승인 카드"}] ${new Date(c.expiresAt).toLocaleTimeString()}까지 기다립니다`);
    if (c.kind === "approval") {
      console.error(c.title);
      for (const r of c.rows) console.error(`  ${r.name}: ${r.value}`);
      if (c.note) console.error(c.note);
      console.error("(에이전트가 스스로 묻는 확인입니다. 거절해도 플랫폼이 그 일을 막지는 않습니다)");
      if (/^y/i.test((await ask("승인할까요? [y/N] ")).trim())) return { id: c.id, approve: true };
      return { id: c.id, approve: false, reason: (await ask("거절 까닭(선택): ")).trim() };
    }
    const answers: { picked: number[]; text: string }[] = [];
    for (const q of c.questions) {
      console.error(`\n${q.question}${q.multiple ? " (여러 개 고를 수 있음)" : ""}`);
      q.options.forEach((o, i) => console.error(`  ${i + 1}) ${o}`));
      for (;;) {
        const line = (await ask(q.multiple ? "번호(쉼표로 구분) 또는 직접 입력: " : "번호 또는 직접 입력: ")).trim();
        const nums = /^\d+(\s*,\s*\d+)*$/.test(line) ? [...new Set(line.split(",").map((n) => Number(n) - 1))] : null;
        if (nums && nums.every((n) => n >= 0 && n < q.options.length) && (q.multiple || nums.length === 1)) { answers.push({ picked: nums, text: "" }); break; }
        if (!nums && line) { answers.push({ picked: [], text: line }); break; }
        console.error("다시 입력하세요");
      }
    }
    return { id: c.id, answers };
  } finally { rl.close(); }
}

try {
  const profile = AGENT_PROFILE || (await api.profiles())[0]?.name;
  if (!profile) throw new Error("이 키로 쓸 수 있는 프로파일이 없습니다");
  const session = await api.createSession(profile, { name: "api 예제", ...(AGENT_LOT ? { lot: AGENT_LOT } : {}) });
  console.error(`[세션] ${profile}/${session.id}`);
  try {
    const req: MessageRequest = { message, timeoutSec: 600, ...(interactive ? { cards: true } : {}) };
    const reply = await api.send(session, req, (e) => {
      if (e.type === "text") process.stdout.write(e.delta);
      else if (e.type === "tool_start") { if (e.name !== "ask_user") console.error(`\n[도구] ${e.name}`); }
      else if (e.type === "card" && e.state === "open") { // 스트림 읽기를 막지 않도록 입력은 따로 기다린다
        const ac = new AbortController();
        waiting.set(e.id, ac);
        (async () => {
          for (;;) {
            const a = await readAnswer(e, ac.signal);
            try { return await api.answerCard(session, a); } catch (err) {
              // 400: 서버가 받지 않은 답(예: 직접 입력이 1000자를 넘음). 카드는 아직 열려 있으므로 다시 묻는다
              if (!(err instanceof ApiError && err.status === 400) || ac.signal.aborted) throw err;
              console.error(`[카드] 서버가 답을 받지 않았습니다(${err.message}). 다시 입력하세요`);
            }
          }
        })()
          .catch((err) => { if (!ac.signal.aborted) console.error(`[카드] 답하지 못했습니다: ${(err as Error).message}`); })
          .finally(() => waiting.delete(e.id));
      } else if (e.type === "card") { // 닫힘: 아직 입력을 기다리고 있으면(다른 곳에서 답함, 한도, 중단) 그만 읽는다
        const ac = waiting.get(e.id);
        if (ac) { ac.abort(); console.error(`\n[카드] 닫힘: ${e.state}`); }
      }
    });
    process.stdout.write("\n");
    if (reply.structured !== undefined) console.log(JSON.stringify(reply.structured, null, 2)); // 프로파일에 responseSchema가 있을 때
    console.error(`[사용] 입력 ${reply.usage?.input ?? "?"} / 출력 ${reply.usage?.output ?? "?"} 토큰, 문맥 ${reply.contextPct ?? "?"}%`);
  } finally {
    if (!KEEP) await api.deleteSession(session);
  }
} catch (e) {
  console.error(e instanceof ApiError ? `실패 (${e.status}): ${e.message}` : `실패: ${(e as Error)?.message ?? e}${(e as any)?.cause?.message ? ` (${(e as any).cause.message})` : ""}`); // 주소가 틀리면 "fetch failed (connect ECONNREFUSED …)"
  process.exit(1);
}
