// The functions the desktop app's preload gives the screen (desktop/preload.cjs). Absent in a plain browser.
export type Card = { title: string; note: string; text: string; profile: string };
// Pi versions (desktop/lib/pi-manager.mjs): the main process decides every flag and enforces every rule; the screen only shows them.
export type PiBusy = { kind: "install" | "remove"; version: string; since: number };
export type PiResult = { ok: boolean; text: string };
export type PiInstalled = { version: string; bundled: boolean; tested: boolean; usedBy: string[]; removeProblem: string };
export type PiState = { installed: PiInstalled[]; available: { versions: { version: string; tested: boolean; blocked: string }[] } | { error: string }; busy: PiBusy | null; last: PiResult | null };
export type Cowork = {
  pickFolder(): Promise<string | null>;
  readCards(): Promise<{ cards: Card[]; error?: string }>;
  writeCards(cards: Card[]): Promise<void>;
  piVersions(): Promise<PiState>;
  installPi(version: string): Promise<PiResult>;
  removePi(version: string): Promise<PiResult>;
  attention(on: boolean): Promise<void>; // a confirmation card waits (true) or not (false): the window title and the taskbar flash
};
declare global { interface Window { cowork?: Cowork } }

export function bridge(w: { cowork?: Cowork } | undefined = typeof window === "undefined" ? undefined : window): Cowork | null {
  return w?.cowork ?? null;
}
