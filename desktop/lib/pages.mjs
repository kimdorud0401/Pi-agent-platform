import { closeSync, fstatSync, openSync, readSync } from "node:fs";

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
// Dark ground and light text like the app screen (#17131A, #ECE6EE); the button is the accent fill with white text.
const page = (body, css = "") => `<!doctype html><html lang="ko"><meta charset="utf-8"><title>MAGENTA Cowork</title>
<style>html{color-scheme:dark}body{font:15px/1.5 "Segoe UI","Malgun Gothic",sans-serif;margin:0;padding:48px;color:#ece6ee;background:#17131a}h1{font-size:20px}pre{background:#201a24;border:1px solid #3a2f40;padding:12px;overflow:auto;max-height:50vh;font-size:12px}a.button{display:inline-block;padding:8px 16px;background:#9C3A74;color:#fff;text-decoration:none;border-radius:6px}.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}${css}</style>
<body>${body}</body></html>`;

/** `n` star positions as one box-shadow list. Seeded, so the page is the same on every start. */
function stars(n, seed) {
  let s = seed;
  const r = () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  return Array.from({ length: n }, () => `${Math.round(r() * 3000)}px ${Math.round(r() * 2000)}px #fff`).join(",");
}

// The owner's splash in the middle, the drifting stars behind it, in CSS only: the page still needs no script. Each star layer is 2000px tall and repeats itself once below, so the drift loops without a jump.
// The splash image already says "Loading...", so there is no visible text; the heading stays for screen readers. Its side edges fade into the page colour (the image's edge colour).
const SPACE = `body{padding:0;height:100vh;overflow:hidden;background:#1c0113}
.s{position:absolute;top:0;left:0;border-radius:50%;animation:drift linear infinite,tw 4s ease-in-out infinite alternate}
.s::after{content:"";position:absolute;top:2000px;left:0;width:inherit;height:inherit;border-radius:50%;box-shadow:inherit}
.s1{width:1px;height:1px;box-shadow:${stars(600, 1)};animation-duration:160s,5s}
.s2{width:2px;height:2px;box-shadow:${stars(180, 2)};animation-duration:90s,3.5s}
.s3{width:3px;height:3px;box-shadow:${stars(50, 3)};animation-duration:50s,2.5s}
.splash{position:absolute;top:0;left:50%;height:100%;width:auto;max-width:100%;transform:translateX(-50%);object-fit:contain;-webkit-mask-image:linear-gradient(90deg,transparent,#000 14%,#000 86%,transparent);mask-image:linear-gradient(90deg,transparent,#000 14%,#000 86%,transparent)}
@keyframes drift{to{transform:translateY(-2000px)}}
@keyframes tw{from{opacity:.55}to{opacity:1}}
@media (prefers-reduced-motion:reduce){*,*::after,*::before{animation:none!important}}`;

/** @param {string} splashUrl the file: address of pages/splash.webp (a data: page cannot read a file: image, and the image would be too long for the address) */
export const startingPage = (splashUrl) => page(`<div class="s s1"></div><div class="s s2"></div><div class="s s3"></div><img class="splash" src="${esc(splashUrl)}" alt=""><div class="sr"><h1>시작하는 중</h1><p>서버를 켜고 있습니다. 처음 켤 때나 끈 직후에 다시 켤 때는 더 걸립니다.</p></div>`, SPACE);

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
