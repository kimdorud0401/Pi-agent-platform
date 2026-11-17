// Cuts at the last newline inside the first `max` chars; otherwise at `max`, never inside a surrogate pair.
export function splitReply(text: string, max: number): string[] {
  if (max < 2) throw new RangeError("max must be at least 2");
  const parts: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const nl = rest.slice(0, max).lastIndexOf("\n");
    let cut = nl >= 0 ? nl + 1 : max;
    if (nl < 0) {
      const c = rest.charCodeAt(cut - 1);
      if (c >= 0xd800 && c <= 0xdbff) cut--; // high surrogate at the end: move the cut before it
    }
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) parts.push(rest);
  return parts;
}

export function errorSentence(status: number, reason?: string): string {
  const tail = reason ? ` (${reason.slice(0, 200)})` : "";
  switch (status) {
    case 0:
      return "오류: 관문에 연결하지 못했습니다. 잠시 뒤 다시 보내 주세요.";
    case 401:
      return "오류: 연결 서비스의 키에 문제가 있습니다. 관리자에게 알려 주세요.";
    case 403:
      return `오류: 권한이 없습니다.${tail}`;
    case 404:
      return `오류: 연결된 세션을 찾지 못했습니다. /lot 또는 /new로 다시 연결해 주세요.${tail}`;
    case 503:
    case 504:
      return `오류: 관문이 응답하지 않습니다. 잠시 뒤 다시 보내 주세요.${tail}`;
    default:
      return `오류: 요청을 처리하지 못했습니다 (상태 ${status}).${tail}`;
  }
}
