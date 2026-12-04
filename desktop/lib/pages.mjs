import { closeSync, fstatSync, openSync, readSync } from "node:fs";

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const page = (body) => `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><html lang="ko"><meta charset="utf-8"><title>MAGENTA Cowork</title>
<style>body{font:15px/1.5 "Segoe UI","Malgun Gothic",sans-serif;margin:0;padding:48px;color:#222}h1{font-size:20px}pre{background:#f4f4f4;padding:12px;overflow:auto;max-height:50vh;font-size:12px}a.button{display:inline-block;padding:8px 16px;background:#333;color:#fff;text-decoration:none;border-radius:4px}</style>
<body>${body}</body></html>`)}`;

export const startingPage = () => page("<h1>시작하는 중</h1><p>서버를 켜고 있습니다. 처음 켤 때나 끈 직후에 다시 켤 때는 더 걸립니다.</p>");

export const stoppingPage = () => page("<h1>끄는 중</h1><p>서버를 내리고 있습니다. 다 내려가면 창이 닫힙니다.</p>");

/** The links `cowork:open-logs` and `cowork:retry` are handled by the main process, so the page needs no script. */
export const failedPage = (/** @type {string} */ reason, /** @type {string} */ logTail, retry = false) =>
  page(`<h1>서버를 사용할 수 없습니다</h1><p>${esc(reason)}</p><p>${retry ? '<a class="button" href="cowork:retry">다시 열기</a> ' : ""}<a class="button" href="cowork:open-logs">로그 폴더 열기</a></p>${logTail ? `<pre>${esc(logTail)}</pre>` : ""}`);

/** The last `lines` lines of the last 16 KB of a file; "" when it is missing. */
export function tailOf(file, lines = 20) {
  try {
    const fd = openSync(file, "r");
    try {
      const size = fstatSync(fd).size, from = Math.max(0, size - 16384), buf = Buffer.alloc(size - from);
      readSync(fd, buf, 0, buf.length, from);
      return buf.toString("utf8").split(/\r?\n/).filter(Boolean).slice(-lines).join("\n");
    } finally { closeSync(fd); }
  } catch { return ""; }
}
