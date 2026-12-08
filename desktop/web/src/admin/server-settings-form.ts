// Pure helpers of the server settings screen. Values are strings; an empty one means "back to the default".
export function changedValues(orig: Record<string, string>, cur: Record<string, string>): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const k of Object.keys(cur)) { const v = cur[k]!.trim(); if (v !== (orig[k] ?? "")) out[k] = v === "" ? null : v; }
  return out;
}

export function dirtyGroups(groups: { id: string; items: { key: string }[] }[], orig: Record<string, string>, cur: Record<string, string>): Set<string> {
  const ch = changedValues(orig, cur);
  return new Set(groups.filter((g) => g.items.some((i) => i.key in ch)).map((g) => g.id));
}

// Hint line under an editable item: default (with unit unless shownDef) and range; "" when there is neither.
export function hintText(i: { min?: number; max?: number; def?: number | string; shownDef?: string; unit?: string }): string {
  const d = i.shownDef ?? (i.def !== undefined ? `${i.def}${i.unit ?? ""}` : undefined);
  const range = i.min !== undefined && i.max !== undefined ? `${i.min}~${i.max}` : i.min !== undefined ? `${i.min} 이상` : i.max !== undefined ? `${i.max} 이하` : "";
  return [d !== undefined ? `기본값 ${d}` : "", range].filter(Boolean).join(", ");
}

// 15 s: the runner's STOP_WAIT_MS (tools/single-node.mjs), which caps the agent server's DRAIN_SEC whatever its value.
export function restartText(active: number, drains: boolean): string {
  return drains ? `서비스를 다시 시작합니다. 실행 중인 세션 ${active}개는 최대 15초 기다린 뒤 중단됩니다.` : `서비스를 다시 시작합니다. 실행 중인 세션 ${active}개는 바로 중단됩니다.`;
}

// The restart poll stops after SETTLED_POLLS answers in a row with restartNeeded false: the runner proves a start (and removes
// or leaves .rolledback) only 5 s after the new gateway answers. A failed poll (null) or restartNeeded true counts from 0 again.
export const SETTLED_POLLS = 6;
export function quietPolls(count: number, poll: { restartNeeded: boolean } | null): number {
  return poll && !poll.restartNeeded ? count + 1 : 0;
}
