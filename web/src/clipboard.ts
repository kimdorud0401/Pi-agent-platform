// navigator.clipboard is missing on plain-http origins, so a sync throw must land in the same failure path (as admin/Keys.tsx).
export const copyText = (text: string): Promise<boolean> =>
  Promise.resolve().then(() => navigator.clipboard.writeText(text)).then(() => true, () => false);
