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
  const keys: string[] = [];
  body.forEach((l, i) => {
    const k = ERR.test(l) ? 1 : WARN.test(l) ? 2 : 0;
    kind.push(k);
    if (k === 1) errIdx.push(i);
    const t = TS.exec(l)?.[0];
    if (t) { tsFirst ||= t; tsLast = t; }
    const key = template(l);
    keys.push(key);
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
      const rare: number[] = [];
      for (let i = 0; i < n && rare.length < 30; i++) if ((tpl.get(keys[i])?.n ?? 3) <= 2) rare.push(i); // overflowed templates have unknown count: skip
      if (!rare.length) return true;
      if (!add("드문 줄 (조치·복구·정비 기록일 수 있다):")) return false;
      return rare.every((i) => add(`${firstLine + i}| ${body[i].slice(0, 160)}`));
    },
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

// shortcut: sorts timestamps as strings (same format across files assumed), upgrade if devices log different formats
export function crossTimeline(files: { file: string; lines: string[]; firstLine: number }[], maxBytes = 4096): string {
  const cand: { ts: string; text: string }[] = [];
  let withCand = 0;
  for (const f of files) {
    const body = f.lines.map((l) => l.replace(TAG, ""));
    const keys = body.map(template);
    const cnt = new Map<string, number>();
    for (const k of keys) cnt.set(k, (cnt.get(k) ?? 0) + 1);
    const before = cand.length;
    body.forEach((l, i) => {
      const ts = TS.exec(l)?.[0];
      if (ts && (ERR.test(l) || WARN.test(l) || cnt.get(keys[i])! <= 2)) cand.push({ ts, text: `${ts} ${f.file}:${f.firstLine + i}| ${l.slice(0, 120)}` });
    });
    if (cand.length > before) withCand++;
  }
  if (withCand < 2) return "";
  cand.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0)); // Array.sort is stable
  const out: string[] = [];
  let bytes = 0;
  const more = (k: number) => `…(${k}줄 더)`;
  for (const [i, c] of cand.entries()) {
    const rest = cand.length - i;
    // reserve room for the "more" line unless this is the last candidate
    const need = Buffer.byteLength(c.text) + 1 + (rest > 1 ? Buffer.byteLength(more(rest - 1)) + 1 : 0);
    if (bytes + need > maxBytes) { out.push(more(rest)); break; }
    bytes += Buffer.byteLength(c.text) + 1; out.push(c.text);
  }
  return out.join("\n");
}
