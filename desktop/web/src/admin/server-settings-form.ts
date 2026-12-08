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

export function restartText(active: number, drains: boolean, drainSec: string): string {
  return drains ? `서비스를 다시 시작합니다. 실행 중인 세션 ${active}개는 최대 ${drainSec}초 기다린 뒤 중단됩니다.` : `서비스를 다시 시작합니다. 실행 중인 세션 ${active}개는 바로 중단됩니다.`;
}
