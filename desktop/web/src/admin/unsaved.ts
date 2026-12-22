// Unsaved edits per admin tab, so App (tab change) and the browser (reload/close) ask before they are lost.
const dirty = new Map<string, boolean>();
const any = () => [...dirty.values()].some(Boolean);

export const setUnsaved = (tab: string, d: boolean) => { dirty.set(tab, d); };
// tab: only that one's edits would be lost.
export const leaveOk = (tab?: string): boolean => !(tab ? dirty.get(tab) : any()) || window.confirm("저장하지 않은 변경이 있습니다. 버리고 이동할까요?");

if (typeof window !== "undefined") window.addEventListener("beforeunload", (e) => { if (any()) { e.preventDefault(); e.returnValue = ""; } });
