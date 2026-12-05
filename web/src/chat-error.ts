import { errText } from "./api.ts";

export type ChatErr = { text: string; action: "check" | null };

// Chat-only wording. check: the message may have reached the server, so the chat asks it (status, history) before any resend.
export function chatErr(e: { status?: number; message?: string }): ChatErr {
  const m = e.message ?? "";
  if (m === "응답이 중간에 끊겼습니다") return { text: "연결이 끊겼습니다. 작업은 계속되고 있을 수 있습니다", action: "check" };
  switch (e.status) {
    case 503: return { text: "서버가 바쁘거나 준비 중입니다. 잠시 후 다시 시도하세요", action: "check" };
    case 429: return { text: "오늘 사용 한도를 넘었습니다", action: null }; // body "daily usage limit reached" (#7)
    case 504: return { text: "응답 시간이 초과되어 중단했습니다", action: "check" };
    case 413: return { text: "메시지가 너무 깁니다", action: null };
    case 404: return { text: "세션이 없습니다(삭제되었을 수 있음)", action: null };
    case 409: return { text: "세션이 다른 요청을 처리 중입니다", action: "check" };
    case 502:
      if (m.includes("구독 로그인")) return { text: m, action: null };
      if (m.includes("run aborted")) return { text: "중단했습니다", action: null };
      if (m.includes("model returned no answer") || m.includes("agent failed to start")) return { text: "모델이 답하지 못했습니다. 계속되면 관리자에게 알리세요", action: "check" };
      return { text: "연결이 끊겼습니다. 작업은 계속되고 있을 수 있습니다", action: "check" };
    case undefined:
      if (e instanceof TypeError) return { text: "서버에 연결할 수 없습니다", action: "check" };
  }
  return { text: errText(e), action: null };
}
