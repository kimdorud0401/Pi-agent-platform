import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
// @ts-expect-error plain JS modules without type declarations
import { runtimeLayout, useAppWeb } from "../../desktop/lib/layout.mjs";
// @ts-expect-error
import { failedPage, startingPage, stoppingPage, tailOf } from "../../desktop/lib/pages.mjs";

const dir = mkdtempSync(path.join(tmpdir(), "cowork-pages-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const html = (page: string) => page; // the pages are HTML text; the window loads them as a file (not a data: address)
const SPLASH = "file:///C:/app/pages/splash.webp";

test("실패 화면: 이유와 로그를 HTML로 이스케이프하고 로그 폴더 열기 링크를 가짐", () => {
  const page = html(failedPage("<b>끝났습니다</b>", "[gateway] x<script>alert(1)</script>"));
  assert.ok(!page.includes("<script>") && !page.includes("<b>끝"));
  assert.ok(page.includes("&lt;script&gt;"));
  assert.ok(page.includes('href="cowork:open-logs"') && page.includes("로그 폴더 열기"));
  assert.ok(!page.includes("cowork:retry"));
});

test("실패 화면: 서버는 떠 있고 화면만 못 열었을 때는 다시 열기 링크도 가짐; 끄는 중 화면", () => {
  assert.ok(html(failedPage("화면을 열지 못했습니다(ERR_FAILED).", "", true)).includes('href="cowork:retry"'));
  assert.ok(html(stoppingPage()).includes("<h1>끄는 중</h1>"));
  const starting = html(startingPage(SPLASH));
  assert.ok(starting.includes("<h1>시작하는 중</h1>") && starting.includes("@keyframes drift") && !starting.includes("<script"));
  assert.ok(starting.includes(`class="splash" src="${SPLASH}"`));
  for (const gone of ["planet", "shoot", "neb", "orbit"]) assert.ok(!starting.includes(gone), gone);
  assert.equal(startingPage(SPLASH), startingPage(SPLASH));
  assert.ok(!html(stoppingPage()).includes("<script") && !html(failedPage("x", "")).includes("<script"));
  assert.ok(html(stoppingPage()).includes("#17131a") && html(failedPage("x", "")).includes("#17131a")); // the same dark ground as the app screen
});

test("tailOf: 마지막 줄들만, 파일이 없으면 빈 문자열", () => {
  const f = path.join(dir, "runner.log");
  writeFileSync(f, Array.from({ length: 50 }, (_, i) => `line ${i}`).join("\r\n") + "\r\n");
  assert.equal(tailOf(f, 3), "line 47\nline 48\nline 49");
  assert.equal(tailOf(path.join(dir, "none.log")), "");
});

test("runtimeLayout: 설치판은 resources의 node(Windows는 node.exe)와 그 옆 npm, platform, app-web, bundled. 개발은 PATH의 node(npm은 그 옆), 저장소, desktop/web/dist, desktop/bundled", () => {
  const o = { resourcesPath: "R:/res", repoDir: "R:/repo" };
  assert.deepEqual(runtimeLayout({ ...o, packaged: true, platform: "win32" }), { nodeExe: path.join("R:/res", "node", "node.exe"), npmCli: path.join("R:/res", "node", "node_modules", "npm", "bin", "npm-cli.js"), platformDir: path.join("R:/res", "platform"), appWebDir: path.join("R:/res", "app-web"), bundledDir: path.join("R:/res", "bundled") });
  assert.equal(runtimeLayout({ ...o, packaged: true, platform: "linux" }).nodeExe, path.join("R:/res", "node", "node"));
  assert.deepEqual(runtimeLayout({ ...o, packaged: false }), { nodeExe: "node", npmCli: null, platformDir: "R:/repo", appWebDir: path.join("R:/repo", "desktop", "web", "dist"), bundledDir: path.join("R:/repo", "desktop", "bundled") });
});

test("useAppWeb: 화면 폴더에 index.html이 있으면 설치판이든 개발이든 앱 화면, 없으면 웹 화면", () => {
  const seen: string[] = [];
  assert.equal(useAppWeb({ appWebDir: "R:/app-web", exists: (f: string) => (seen.push(f), true) }), true);
  assert.deepEqual(seen, [path.join("R:/app-web", "index.html")]);
  assert.equal(useAppWeb({ appWebDir: "R:/app-web", exists: () => false }), false);
});
