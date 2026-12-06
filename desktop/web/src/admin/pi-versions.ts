import type { PiBusy } from "../bridge.ts";

// Words of the Pi version view. Every rule is the main process's (desktop/lib/pi-versions.mjs); these only say what it decided.

export const busyText = (b: PiBusy) => (b.kind === "install" ? `Pi ${b.version} 버전을 설치하는 중입니다. 몇 분 걸릴 수 있습니다.` : `Pi ${b.version} 버전을 지우는 중입니다.`);

export const testedBadge = (tested: boolean) => (tested ? { className: "badge success", text: "시험함" } : { className: "badge warn", text: "시험하지 않은 버전" });

export const removeConfirm = (version: string) => `Pi ${version} 버전을 지울까요? 다시 쓰려면 새로 설치해야 합니다.`;

const parts = (v: string) => v.split(".").map(Number);
/** True when `version` is numerically higher than every installed version. The gateway runs subscription login and token refresh with the highest installed version (src/gateway/subscriptions.ts), so installing it moves them to that version's code at once. */
export function takesOverLogin(version: string, installed: string[]): boolean {
  const [a, b, c] = parts(version);
  return installed.length > 0 && installed.every((i) => { const [x, y, z] = parts(i); return a !== x ? a > x : b !== y ? b > y : c > z; });
}

export const takeoverNote = "설치된 어느 버전보다 높아, 설치하면 구독 로그인과 갱신이 이 버전의 코드로 바뀝니다.";

export const installConfirm = (version: string) => `Pi ${version} 버전을 설치할까요? ${takeoverNote}`;
