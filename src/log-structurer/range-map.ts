// Pure "range map" of a log range: priority-ordered summary sections, cut at maxBytes (UTF-8). Labels are Korean (read by the wiki agent).
const ERR = /error|fail|fatal|exception|abort|alarm|오류|에러|실패|알람/i;
const WARN = /warn|경고|주의/i;
const TS = /\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d|\d\d:\d\d:\d\d/;
const TAG = /^\[(?:enc:[^\]]*|bytes)\] /; // R6 decode tags
const MAX_TEMPLATES = 50_000;

const template = (s: string) =>
  s.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<ID>")
    .replace(/0x[0-9a-f]+|\b[0-9a-f]{8,}\b/gi, "<HEX>")
    .replace(/\d+/g, "<N>")
    .slice(0, 160);

export function rangeMap(lines: string[], firstLine: number, o: { maxBytes?: number; notes?: string[] } = {}): string {
  const max = o.maxBytes ?? 8192;
  const out: string[] = [];
  let bytes = 0;
  const add = (l: string) => { // false once the cap is hit
    const b = Buffer.byteLength(l) + 1;
    if (bytes + b > max) return false;
    bytes += b; out.push(l); return true;
  };
  const n = lines.length;
  const body = lines.map((l) => l.replace(TAG, ""));

  const errIdx: number[] = [];
  const kind: number[] = []; // 0 none, 1 error, 2 warn
  let tsFirst = "", tsLast = "";
  const tpl = new Map<string, { n: number; first: number; last: number }>();
  body.forEach((l, i) => {
    const k = ERR.test(l) ? 1 : WARN.test(l) ? 2 : 0;
    kind.push(k);
    if (k === 1) errIdx.push(i);
    const t = TS.exec(l)?.[0];
    if (t) { tsFirst ||= t; tsLast = t; }
    const key = template(l);
    const e = tpl.get(key);
    if (e) { e.n++; e.last = firstLine + i; }
    else if (tpl.size < MAX_TEMPLATES) tpl.set(key, { n: 1, first: firstLine + i, last: firstLine + i });
  });

  const warns = kind.filter((k) => k === 2).length;
  const sections: (() => boolean)[] = [
    () => add(n ? `줄 ${n}개, 줄 번호 ${firstLine}-${firstLine + n - 1}` : "줄 0개") && (o.notes ?? []).every(add),
    () => !tsFirst || add(`시각: ${tsFirst} ~ ${tsLast}`),
    () => add(`오류류 ${errIdx.length}줄, 경고류 ${warns}줄`),
    () => {
      if (!n) return true;
      if (!add("분포:")) return false;
      for (let b = 0; b < Math.min(10, n); b++) {
        const lo = Math.floor((b * n) / 10), hi = Math.floor(((b + 1) * n) / 10);
        let e = 0, w = 0;
        for (let i = lo; i < hi; i++) kind[i] === 1 ? e++ : kind[i] === 2 && w++;
        if (hi > lo && !add(`줄 ${firstLine + lo}-${firstLine + hi - 1}: 오류 ${e} 경고 ${w}`)) return false;
      }
      return true;
    },
    () => {
      const top = [...tpl.entries()].filter(([, v]) => v.n > 1).sort((a, b) => b[1].n - a[1].n || a[1].first - b[1].first).slice(0, 15);
      if (!top.length) return true;
      if (!add("반복 틀 상위:")) return false;
      return top.every(([k, v]) => add(`${v.n}회 (줄 ${v.first}~${v.last}) ${k}`));
    },
    () => add(`한 번만 나온 틀 ${[...tpl.values()].filter((v) => v.n === 1).length}개`),
    () => {
      if (!errIdx.length) return true;
      if (!add("처음 오류류 줄:")) return false;
      return errIdx.slice(0, 20).every((i) => add(`${firstLine + i}| ${body[i].slice(0, 200)}`));
    },
  ];
  for (const s of sections) if (!s()) break;
  return out.join("\n");
}
