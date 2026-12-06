import type { PiBusy } from "../bridge.ts";

// Words of the Pi version view. Every rule is the main process's (desktop/lib/pi-versions.mjs); these only say what it decided.

export const busyText = (b: PiBusy) => (b.kind === "install" ? `Pi ${b.version} 버전을 설치하는 중입니다. 몇 분 걸릴 수 있습니다.` : `Pi ${b.version} 버전을 지우는 중입니다.`);

export const testedBadge = (tested: boolean) => (tested ? { className: "badge success", text: "시험함" } : { className: "badge warn", text: "시험하지 않은 버전" });

export const removeConfirm = (version: string) => `Pi ${version} 버전을 지울까요? 다시 쓰려면 새로 설치해야 합니다.`;
