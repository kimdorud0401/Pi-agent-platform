import { assertName } from "../shared/names.ts";
import type { IncomingMessage } from "./adapters/index.ts";
import type { Gw, GwResult } from "./gateway-client.ts";
import type { State } from "./state.ts";
import { errorSentence } from "./text.ts";

export type HandlerDeps = { gw: Gw; state: State; defaultProfile?: string; replyTimeoutSec: number };
export type Handled = { text: string; profile?: string; session?: string };

export const HELP = [
  "/lot <lot> [프로파일] - 해당 lot의 기준 세션 복사본에 연결",
  "/new [프로파일] - 새 세션을 만들어 연결",
  "/stop - 진행 중인 작업 중단",
  "/where - 현재 연결 확인",
  "/help - 이 도움말",
].join("\n");

const COMMANDS = ["/lot", "/new", "/stop", "/where", "/help"];
const ok = (r: GwResult) => r.status >= 200 && r.status < 300;
// Only the gateway's own {error} string may reach the chat; status 0 never carries a reason.
const fail = (r: GwResult, extra: Partial<Handled> = {}): Handled => ({
  text: errorSentence(r.status, typeof r.body?.error === "string" ? r.body.error : undefined), ...extra,
});

export function createHandler(d: HandlerDeps): (msg: IncomingMessage) => Promise<Handled> {
  const msgTimeout = (d.replyTimeoutSec + 30) * 1000;

  async function lot(conversation: string, args: string[]): Promise<Handled> {
    if (!args[0]) return { text: HELP };
    const lotName = args[0];
    const profile = args[1] ?? d.defaultProfile;
    try {
      assertName("lot", lotName);
      if (profile) assertName("profile", profile);
    } catch {
      return { text: "오류: lot 또는 프로파일 이름이 올바르지 않습니다." };
    }
    if (!profile) return { text: "오류: 프로파일을 지정해 주세요. 예: /lot <lot> <프로파일>" };
    const copy = () => d.gw("POST", `/v1/sessions/${profile}/lot-${lotName}/copy`, {}, msgTimeout);
    let r = await copy();
    if (r.status === 404) {
      const made = await d.gw("POST", "/v1/sessions", { profile, lot: lotName, base: true });
      if (made.status === 403) return { text: "기준 세션이 아직 없습니다. 관리자가 먼저 만들어야 합니다." };
      if (!ok(made)) return fail(made);
      r = await copy();
    }
    if (!ok(r)) return fail(r);
    if (typeof r.body?.id !== "string") return fail({ status: 502, body: undefined }); // keep the old binding
    const session: string = r.body.id;
    await d.state.setBinding({ conversation, profile, session, lot: lotName });
    return { text: `연결됨: lot ${lotName}, 프로파일 ${profile}, 세션 ${session}`, profile, session };
  }

  async function fresh(conversation: string, args: string[]): Promise<Handled> {
    const profile = args[0] ?? d.defaultProfile;
    if (profile) {
      try { assertName("profile", profile); } catch { return { text: "오류: 프로파일 이름이 올바르지 않습니다." }; }
    } else return { text: "오류: 프로파일을 지정해 주세요. 예: /new <프로파일>" };
    const r = await d.gw("POST", "/v1/sessions", { profile });
    if (!ok(r)) return fail(r);
    if (typeof r.body?.id !== "string") return fail({ status: 502, body: undefined }); // keep the old binding
    const session: string = r.body.id;
    await d.state.setBinding({ conversation, profile, session });
    return { text: `새 세션 연결됨: 프로파일 ${profile}, 세션 ${session}`, profile, session };
  }

  return async (msg) => {
    if (!msg.text.trim()) return { text: HELP }; // blank text is never sent to the agent
    const words = msg.text.trim().split(/\s+/);
    const cmd = COMMANDS.includes(words[0]!) ? words[0] : undefined;
    const args = words.slice(1);
    if (cmd === "/lot") return lot(msg.conversation, args);
    if (cmd === "/new") return fresh(msg.conversation, args);
    if (cmd === "/help") return { text: HELP };
    const b = await d.state.getBinding(msg.conversation);
    if (cmd === "/where") {
      if (!b) return { text: `연결된 세션이 없습니다.\n${HELP}` };
      return { text: `프로파일 ${b.profile}, 세션 ${b.session}${b.lot ? `, lot ${b.lot}` : ""}`, profile: b.profile, session: b.session };
    }
    if (!b) return { text: HELP };
    const who = { profile: b.profile, session: b.session };
    const base = `/v1/sessions/${b.profile}/${b.session}`;
    if (cmd === "/stop") {
      const r = await d.gw("POST", `${base}/abort`);
      return ok(r) ? { text: "작업을 중단했습니다.", ...who } : fail(r, who);
    }
    const r = await d.gw("POST", `${base}/messages`, { message: msg.text, timeoutSec: d.replyTimeoutSec }, msgTimeout);
    if (r.status !== 200) return fail(r, who);
    return { text: typeof r.body?.text === "string" && r.body.text ? r.body.text : "(빈 답)", ...who };
  };
}
