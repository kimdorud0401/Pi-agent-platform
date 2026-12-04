const p2 = (n: number) => String(n).padStart(2, "0");

// Today: HH:mm; another day: M/D HH:mm. `now` is injectable for tests.
export function fmtAt(at: number, now = Date.now()): string {
  const d = new Date(at), n = new Date(now), hm = `${p2(d.getHours())}:${p2(d.getMinutes())}`;
  return d.toDateString() === n.toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

// 850 -> "850", 12345 -> "12.3k", 1_500_000 -> "1.5M"
export function fmtTokens(n: number): string {
  if (n < 1000) return String(Math.round(n));
  const k = Math.round(n / 100) / 10;
  return k < 1000 ? `${k}k` : `${Math.round(n / 100_000) / 10}M`;
}
