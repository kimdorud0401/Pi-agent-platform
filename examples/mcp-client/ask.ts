// 사용 예: MCP로 붙어 도구 목록을 보고, 세션을 만들어 질문 하나를 보낸다.
//   AGENT_URL=http://localhost:8080 AGENT_KEY=<키> node examples/mcp-client/ask.ts "안녕?"
// 선택: AGENT_PROFILE(비우면 첫 프로파일), AGENT_LOT(그 lot에 묶인 세션)
import { connectAgentMcp } from "./client.ts";

const { AGENT_URL, AGENT_KEY, AGENT_PROFILE, AGENT_LOT } = process.env;
if (!AGENT_URL || !AGENT_KEY) { console.error("AGENT_URL과 AGENT_KEY가 필요합니다"); process.exit(1); }
const message = process.argv[2] ?? "안녕? 한 줄로 자기소개 해줘.";

let mcp: Awaited<ReturnType<typeof connectAgentMcp>> | undefined;
try {
  mcp = await connectAgentMcp({ url: AGENT_URL, key: AGENT_KEY });
  console.error("[도구] " + (await mcp.tools()).map((t) => t.name).join(", "));
  console.error("[라이브러리] " + (await mcp.library()).map((c) => c.name).join(", ")); // 세션 없이 읽는 위키: wikiPages, wikiPage, searchWiki는 client.ts
  const profile = AGENT_PROFILE || (await mcp.profiles())[0]?.name;
  if (!profile) throw new Error("이 키로 쓸 수 있는 프로파일이 없습니다");
  const session = await mcp.createSession(profile, { name: "mcp 예제", ...(AGENT_LOT ? { lot: AGENT_LOT } : {}) });
  console.error(`[세션] ${profile}/${session.id}`);
  const answer = await mcp.send(session, message, (p) => console.error(`[진행] ${p}`));
  console.log(answer);
  console.error(`[기록] ${(await mcp.history(session)).length}개`);
} catch (e: any) {
  console.error(`실패: ${e?.message ?? e}${e?.cause?.message ? ` (${e.cause.message})` : ""}`); // 주소가 틀리면 "fetch failed (connect ECONNREFUSED …)"
  process.exitCode = 1;
} finally {
  await mcp?.close();
}
