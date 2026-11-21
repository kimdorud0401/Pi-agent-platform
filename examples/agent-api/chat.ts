// 사용 예: 세션을 만들고 질문 하나를 보내 답을 출력한다.
//   AGENT_URL=http://localhost:8080 AGENT_KEY=<관리 화면에서 발급한 키> node examples/agent-api/chat.ts "안녕?"
// 선택: AGENT_PROFILE(비우면 첫 프로파일), AGENT_LOT(그 lot에 묶인 세션), KEEP=1(끝나도 세션을 지우지 않음)
import { ApiError, agentClient } from "./client.ts";

const { AGENT_URL, AGENT_KEY, AGENT_PROFILE, AGENT_LOT, KEEP } = process.env;
if (!AGENT_URL || !AGENT_KEY) { console.error("AGENT_URL과 AGENT_KEY가 필요합니다"); process.exit(1); }
const message = process.argv[2] ?? "안녕? 한 줄로 자기소개 해줘.";

const api = agentClient({ url: AGENT_URL, key: AGENT_KEY });
try {
  const profile = AGENT_PROFILE || (await api.profiles())[0]?.name;
  if (!profile) throw new Error("이 키로 쓸 수 있는 프로파일이 없습니다");
  const session = await api.createSession(profile, { name: "api 예제", ...(AGENT_LOT ? { lot: AGENT_LOT } : {}) });
  console.error(`[세션] ${profile}/${session.id}`);
  try {
    await api.send(session, message, (e) => {
      if (e.type === "text") process.stdout.write(e.delta);
      else if (e.type === "tool_start") console.error(`\n[도구] ${e.name}`);
    });
    process.stdout.write("\n");
  } finally {
    if (!KEEP) await api.deleteSession(session);
  }
} catch (e) {
  console.error(e instanceof ApiError ? `실패 (${e.status}): ${e.message}` : e);
  process.exit(1);
}
