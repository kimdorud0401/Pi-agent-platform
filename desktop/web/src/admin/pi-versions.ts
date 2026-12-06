import type { PiBusy } from "../bridge.ts";

// Words of the Pi version view. Every rule is the main process's (desktop/lib/pi-versions.mjs); these only say what it decided.

export const busyText = (b: PiBusy) => (b.kind === "install" ? `Pi ${b.version} 버전을 설치하는 중입니다. 몇 분 걸릴 수 있습니다.` : `Pi ${b.version} 버전을 지우는 중입니다.`);

export const testedBadge = (tested: boolean) => (tested ? { className: "badge success", text: "시험함" } : { className: "badge warn", text: "시험하지 않은 버전" });

// The gateway's reading of a name (src/gateway/subscription-pi.ts numeric): the leading numbers; a name without them is below every version.
const numeric = (v: string): number[] | null => /^\d+(?:\.\d+)*/.exec(v)?.[0].split(".").map(Number) ?? null;
/** True when `version` is numerically higher than every installed version, as the gateway orders them: a name that does not start with a number (a folder made by hand) is below every version, so it is left out here. The gateway runs subscription login and token refresh with the highest installed version (src/gateway/subscriptions.ts), so installing it moves them to that version's code at once. */
export function takesOverLogin(version: string, installed: string[]): boolean {
  const a = numeric(version), others = installed.map(numeric).filter((x): x is number[] => x !== null);
  return !!a && installed.length > 0 && others.every((x) => { for (let i = 0; i < Math.max(a.length, x.length); i++) { const d = (a[i] ?? 0) - (x[i] ?? 0); if (d) return d > 0; } return false; });
}

/** The version subscription login and refresh move to when `version` (the highest installed one) is removed; null when it is not the highest or no other version has a number name. */
export function loginAfterRemoval(version: string, installed: string[]): string | null {
  const rest = installed.filter((v) => v !== version);
  if (!takesOverLogin(version, rest)) return null;
  return rest.find((v) => numeric(v) && takesOverLogin(v, rest.filter((x) => x !== v))) ?? null;
}

export const removeConfirm = (version: string, installed: string[] = []) => {
  const next = loginAfterRemoval(version, installed);
  return `Pi ${version} 버전을 지울까요? 다시 쓰려면 새로 설치해야 합니다.${next ? ` 설치된 버전 가운데 가장 높아, 지우면 구독 로그인과 갱신이 Pi ${next} 버전의 코드로 바뀝니다.` : ""}`;
};

export const takeoverNote = "설치된 어느 버전보다 높아, 설치하면 구독 로그인과 갱신이 이 버전의 코드로 바뀝니다.";

export const installConfirm = (version: string) => `Pi ${version} 버전을 설치할까요? ${takeoverNote}`;
