import { Orb } from "./Orb.tsx";

// The chat with no session open: the moving orb and a hint. Task 7 adds the title, the input and the start cards here.
export function EmptyChat() {
  return <><Orb /><p className="empty">세션을 선택하세요.</p></>;
}
