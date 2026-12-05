import type { Line } from "./history.ts";

// What a failed send left on the server, judged from the server's history (user lines in toChat form) against what was known before it.
// delivered: it arrived (more user lines; or fewer after a summary, but the last one is ours and was not before). resend: it surely did not.
export function afterFailure(server: Line[], sent: string, usersBefore: number, prevLastUser: string | undefined): "delivered" | "resend" | "unsure" {
  const users = server.filter((l) => l.role === "user");
  const last = users[users.length - 1]?.text;
  if (users.length > usersBefore) return "delivered";
  if (last !== sent) return "resend";
  if (prevLastUser !== sent) return "delivered";
  return "unsure"; // the same text twice in a row: cannot tell
}
