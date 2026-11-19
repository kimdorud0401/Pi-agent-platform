// The gateway answers 403 for two different reasons; only "account disabled" is a suspended account.
export const CROSS_SITE = "cross-site request";
export const crossSiteText = (origin: string) =>
  `접속 주소(${origin})가 서버 설정(PUBLIC_URL)과 달라 요청이 거절되었습니다. 설정된 주소로 접속하거나 PUBLIC_URL을 이 주소로 바꾸세요.`;

export function loginErrorText(status: number | undefined, message: string, mode: "password" | "key", origin: string): string {
  if (status === 401) return mode === "password" ? "아이디 또는 비밀번호가 틀립니다" : "인증키가 맞지 않습니다";
  if (status === 403) return message === CROSS_SITE ? crossSiteText(origin) : "정지된 계정입니다";
  if (status === 429) return "시도가 너무 많습니다. 5분 뒤 다시 하세요";
  return message;
}
