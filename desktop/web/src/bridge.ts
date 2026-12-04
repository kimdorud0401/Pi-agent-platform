// The three functions the desktop app's preload gives the screen (desktop/preload.cjs). Absent in a plain browser.
export type Card = { title: string; note: string; text: string; profile: string };
export type Cowork = {
  pickFolder(): Promise<string | null>;
  readCards(): Promise<{ cards: Card[]; error?: string }>;
  writeCards(cards: Card[]): Promise<void>;
};
declare global { interface Window { cowork?: Cowork } }

export function bridge(w: { cowork?: Cowork } | undefined = typeof window === "undefined" ? undefined : window): Cowork | null {
  return w?.cowork ?? null;
}
