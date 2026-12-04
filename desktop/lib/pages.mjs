import { closeSync, fstatSync, openSync, readSync } from "node:fs";

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const page = (body, css = "") => `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><html lang="ko"><meta charset="utf-8"><title>MAGENTA Cowork</title>
<style>body{font:15px/1.5 "Segoe UI","Malgun Gothic",sans-serif;margin:0;padding:48px;color:#222}h1{font-size:20px}pre{background:#f4f4f4;padding:12px;overflow:auto;max-height:50vh;font-size:12px}a.button{display:inline-block;padding:8px 16px;background:#333;color:#fff;text-decoration:none;border-radius:4px}${css}</style>
<body>${body}</body></html>`)}`;

/** `n` star positions as one box-shadow list. Seeded, so the page is the same on every start. */
function stars(n, seed) {
  let s = seed;
  const r = () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  return Array.from({ length: n }, () => `${Math.round(r() * 3000)}px ${Math.round(r() * 2000)}px #fff`).join(",");
}

// Moving space behind the text, in CSS only: the page still needs no script. Each star layer is 2000px tall and repeats itself once below, so the drift loops without a jump.
const SPACE = `body{padding:0;height:100vh;overflow:hidden;color:#e8eaff;background:#05060f}
.neb{position:absolute;inset:-30%;background:radial-gradient(circle at 30% 40%,rgba(226,0,116,.3),transparent 40%),radial-gradient(circle at 70% 60%,rgba(60,120,255,.24),transparent 45%);filter:blur(40px);animation:spin 120s linear infinite}
.s{position:absolute;top:0;left:0;border-radius:50%;animation:drift linear infinite,tw 4s ease-in-out infinite alternate}
.s::after{content:"";position:absolute;top:2000px;left:0;width:inherit;height:inherit;border-radius:50%;box-shadow:inherit}
.s1{width:1px;height:1px;box-shadow:${stars(600, 1)};animation-duration:160s,5s}
.s2{width:2px;height:2px;box-shadow:${stars(180, 2)};animation-duration:90s,3.5s}
.s3{width:3px;height:3px;box-shadow:${stars(50, 3)};animation-duration:50s,2.5s}
.shoot{position:absolute;top:12%;left:-200px;width:160px;height:2px;border-radius:2px;background:linear-gradient(90deg,transparent,#fff);opacity:0;animation:shoot 7s ease-in infinite}
.planet{position:absolute;right:10vw;bottom:12vh;width:150px;height:150px;border-radius:50%;background:radial-gradient(circle at 32% 30%,#ff8ad0,#e20074 45%,#4a0030);box-shadow:0 0 60px rgba(226,0,116,.45);animation:bob 9s ease-in-out infinite alternate}
.orbit{position:absolute;inset:-45px;border-radius:50%;animation:spin 14s linear infinite}
.orbit::before{content:"";position:absolute;top:50%;left:-7px;width:14px;height:14px;border-radius:50%;background:#dfe6ff;box-shadow:0 0 10px #dfe6ff}
.msg{position:absolute;left:10vw;top:36vh;max-width:60vw}
h1{font-size:28px}
h1::after{content:"...";display:inline-block;overflow:hidden;vertical-align:bottom;width:0;animation:dots 1.6s steps(4,end) infinite}
@keyframes drift{to{transform:translateY(-2000px)}}
@keyframes tw{from{opacity:.55}to{opacity:1}}
@keyframes spin{to{transform:rotate(360deg)}}
@keyframes bob{to{transform:translateY(-14px)}}
@keyframes dots{to{width:1.2em}}
@keyframes shoot{0%{transform:translate(0,0) rotate(18deg);opacity:0}4%{opacity:1}18%,100%{transform:translate(120vw,39vw) rotate(18deg);opacity:0}}
@media (prefers-reduced-motion:reduce){*,*::after,*::before{animation:none!important}}`;

export const startingPage = () => page('<div class="neb"></div><div class="s s1"></div><div class="s s2"></div><div class="s s3"></div><div class="shoot"></div><div class="planet"><div class="orbit"></div></div><div class="msg"><h1>시작하는 중</h1><p>서버를 켜고 있습니다. 처음 켤 때나 끈 직후에 다시 켤 때는 더 걸립니다.</p></div>', SPACE);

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
