import type { Line } from "./history.ts";
import { fmtAt, fmtTokens } from "./stamp.ts";

// "14:32 · 입력 12.3k · 출력 850"; nothing when the line has neither time nor tokens.
export function MsgMeta({ line }: { line: Pick<Line, "at" | "usage"> }) {
  const parts = [line.at !== undefined && fmtAt(line.at), line.usage && `입력 ${fmtTokens(line.usage.input)} · 출력 ${fmtTokens(line.usage.output)}`].filter(Boolean);
  if (!parts.length) return null;
  return <small className="meta" title={line.at !== undefined ? new Date(line.at).toLocaleString("ko-KR") : undefined}>{parts.join(" · ")}</small>;
}
