export const fmt = (iso?: string) => { const d = iso ? new Date(iso) : undefined; return d && !isNaN(+d) ? d.toLocaleString() : "-"; };
export const expired = (iso?: string) => !!iso && +new Date(iso) < Date.now();
export const dayStr = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
// "YYYY-MM-DD" (local) -> ISO of 23:59:59.999 that local day, so the key is valid through the whole day.
export const endOfDayIso = (s: string) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d, 23, 59, 59, 999).toISOString(); };
