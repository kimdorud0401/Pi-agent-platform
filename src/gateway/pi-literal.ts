// Pi reads models.json apiKey with $NAME / ${NAME} interpolation and a leading "!" as a command; "$$" and "$!" are the literal escapes.
export const piLiteral = (key: string): string => key.replace(/\$/g, "$$$$").replace(/^!/, "$$!");

export const REVIEW_REASON = "저장된 키에 환경변수($이름) 또는 명령(!) 표기가 있어 연결 시험으로 재현할 수 없습니다";

export const fromPiLiteral = (stored: string): { ok: true; value: string } | { ok: false; reason: string } => {
  if (stored.startsWith("!")) return { ok: false, reason: REVIEW_REASON };
  let value = "";
  for (let i = 0; i < stored.length; i++) {
    if (stored[i] !== "$") { value += stored[i]; continue; }
    const n = stored[++i];
    if (n !== "$" && n !== "!") return { ok: false, reason: REVIEW_REASON };
    value += n;
  }
  return { ok: true, value };
};
