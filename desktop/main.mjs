import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell } from "electron";
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isAdmin } from "./lib/admin-check.mjs";
import { attachBundled, droppedLines } from "./lib/bundled.mjs";
import { readCards, writeCards } from "./lib/cards-file.mjs";
import { runtimeLayout, useAppWeb } from "./lib/layout.mjs";
import { bundledEnv } from "./lib/linux-parts.mjs";
import { failedPage, startingPage, stoppingPage, tailOf } from "./lib/pages.mjs";
import { pageSource } from "./lib/page-source.mjs";
import { bundledVersion, piManager } from "./lib/pi-manager.mjs";
import { pickPorts } from "./lib/ports.mjs";
import { waitReady } from "./lib/readiness.mjs";
import { startRunner } from "./lib/runner.mjs";
import { defaultDataDir, gatewayUrl, nfsDir, ownedSettings, removeKeys, setKeys } from "./lib/settings.mjs";
import { next } from "./lib/state.mjs";

const TITLE = "MAGENTA Cowork";
if (process.platform === "linux" && app.isPackaged) Object.assign(process.env, bundledEnv({ env: process.env, resourcesPath: process.resourcesPath, exists: existsSync })); // the server, the sessions and xdg-open inherit it
const READY_TIMEOUT_MS = 120_000;
const dataDir = path.resolve(process.env.MAGENTA_COWORK_DATA || defaultDataDir({ platform: process.platform, env: process.env, home: app.getPath("home") }));
const logDir = path.join(dataDir, "logs");
const runnerLog = path.join(logDir, "runner.log");
const cardsFile = path.join(dataDir, "app", "start-cards.json");
const pageFile = path.join(dataDir, "app", "page.html"); // the starting, stopping and failure pages are written here and loaded as a file
const here = path.dirname(fileURLToPath(import.meta.url));
const windowIcon = path.join(here, "pages", "icon.png"); // under pages/, which the packaged app ships (build/ is not in files); win.icon in electron-builder.yml keeps build/icon.png for the installer
const layout = runtimeLayout({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, repoDir: path.resolve(here, "..") });
const freeProfileDir = path.join(nfsDir(dataDir), "agent", "profiles", "free");
// Gives the free profile the bundled packages (a path in its settings.json). Never throws; a problem is one line in logs/bundled.log.
const attachPackages = () => {
  const log = (line) => { try { appendFileSync(path.join(logDir, "bundled.log"), `${new Date().toISOString()} ${line}\n`); } catch {} };
  for (const line of droppedLines(attachBundled({ bundledDir: layout.bundledDir, profileDir: freeProfileDir, markerFile: path.join(dataDir, "app", "bundled-packages.json"), log }))) log(line);
};
const pi = piManager({ dataDir, nfsRoot: nfsDir(dataDir), workDir: path.join(dataDir, "app"), logFile: path.join(logDir, "pi-versions.log"), nodeExe: layout.nodeExe, npmCli: layout.npmCli, bundled: bundledVersion(layout.platformDir) });
app.setPath("userData", path.join(dataDir, "electron")); // before ready: later, Electron makes an empty folder under %APPDATA% (~/.config on Linux)

/** @type {import("./lib/state.mjs").State} */
let state = "starting";
/** @type {ReturnType<typeof startRunner> | undefined} */
let runner;
/** @type {BrowserWindow | undefined} */
let win;
let url = "";
let shuttingDown;
const send = (event) => { state = next(state, event); };
// A load rejects when a later load replaces it (the stopping page, a failure page): that is not a failure.
// The page is a file, not a data: address: a data: page cannot read the splash (a file: image), and the image would not fit in an address.
const show = (html) => {
  if (!win || win.isDestroyed()) return Promise.resolve();
  try {
    // A failed write (disk full, file locked) falls back to a data: page; nothing here may throw into shutdown() or fail().
    const src = pageSource(html, (h) => { mkdirSync(path.dirname(pageFile), { recursive: true }); writeFileSync(pageFile, h); });
    return ("file" in src ? win.loadFile(pageFile) : win.loadURL(src.url)).catch(() => {});
  } catch { return Promise.resolve(); }
};
const fail = (reason, retry = false) => show(failedPage(reason, tailOf(runnerLog), retry));

async function shutdown() {
  shuttingDown ??= (async () => {
    send("close");
    show(stoppingPage());
    try { pi.stop(); } catch {} // the runner must be stopped whatever this does
    await runner?.stop();
    send("stopped");
    app.quit();
  })();
  return shuttingDown;
}

/** The web app, once the server is ready. A failed load leaves the server running and offers to load it again. */
function openApp() {
  win?.loadURL(url).catch((e) => { if (state === "ready") fail(`화면을 열지 못했습니다(${e?.code ?? e?.message ?? e}).`, true); });
}

async function boot(gatewayPort, agentPort) {
  const { nodeExe, platformDir, appWebDir } = layout;
  const envFile = path.join(dataDir, "cowork.env");
  if (!existsSync(envFile)) copyFileSync(path.join(platformDir, "single-node.env.example"), envFile);
  chmodSync(envFile, 0o600); // Linux: the runner writes the secrets into this file, and the copy has the example's 0644
  // Without the app screen's index.html the gateway would stop on "WEB_DIR has no index.html", so the line goes and the web screen is served.
  const own = useAppWeb({ appWebDir, exists: existsSync });
  const text = readFileSync(envFile, "utf8");
  writeFileSync(envFile, own ? setKeys(text, ownedSettings(dataDir, gatewayPort, agentPort, appWebDir)) : setKeys(removeKeys(text, ["WEB_DIR"]), ownedSettings(dataDir, gatewayPort, agentPort)));
  // Before the runner: a profile from an earlier run gets its packages before any session starts. A first run has no profile yet; it is done again once the server (which creates it) is ready.
  const hadProfile = existsSync(path.join(freeProfileDir, "profile.json"));
  attachPackages();
  runner = startRunner({ nodeExe, platformDir, envFile, logFile: runnerLog, cwd: dataDir });
  runner.exited.then(({ code, signal }) => {
    const before = state;
    send("runnerExit");
    if (state === "failed" && before !== "failed") fail(`서버 프로그램이 끝났습니다(${code ?? signal}).`);
  });
  const result = await waitReady({ gatewayPort, agentPort, timeoutMs: READY_TIMEOUT_MS, runnerGone: () => runner?.exit() != null });
  if (result === "ready") { send("ready"); if (state === "ready") { if (!hadProfile) attachPackages(); openApp(); } }
  else if (result === "timeout" && state === "starting") { send("timeout"); fail(`${READY_TIMEOUT_MS / 1000}초 안에 서버가 준비되지 않았습니다.`); runner.stop(); }
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => { if (win?.isMinimized()) win.restore(); win?.focus(); });
  app.on("before-quit", (e) => { if (state !== "stopped") { e.preventDefault(); shutdown(); } });
  app.whenReady().then(async () => {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 }); // Linux: other accounts of this PC may not read the sessions; a folder that exists keeps its mode
    mkdirSync(logDir, { recursive: true });
    Menu.setApplicationMenu(null);
    // The web app's copy buttons (navigator.clipboard.writeText) ask for clipboard-sanitized-write; nothing else is granted.
    const allowed = (permission, origin) => permission === "clipboard-sanitized-write" && URL.parse(origin)?.origin === url;
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => callback(allowed(permission, details.requestingUrl)));
    session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) => allowed(permission, origin));
    const { gateway, agent } = await pickPorts(47080, 47081);
    url = gatewayUrl(gateway);
    win = new BrowserWindow({ title: `${TITLE} ${app.getVersion()}`, width: 1280, height: 860, ...(existsSync(windowIcon) ? { icon: windowIcon } : {}), minWidth: 1024, minHeight: 700, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: path.join(here, "preload.cjs") } });
    // The functions of preload.cjs. Only a frame of the gateway's own origin is answered; the starting and failure pages are refused.
    const fromGateway = (e) => { if (URL.parse(e.senderFrame?.url ?? "")?.origin !== url) throw new Error("이 화면에서는 쓸 수 없습니다."); };
    ipcMain.handle("cowork:pick-folder", async (e) => {
      fromGateway(e);
      const r = await dialog.showOpenDialog(win, { properties: ["openDirectory"] });
      return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
    });
    ipcMain.handle("cowork:read-cards", (e) => { fromGateway(e); return readCards(cardsFile); });
    ipcMain.handle("cowork:write-cards", (e, cards) => { fromGateway(e); writeCards(cardsFile, cards); });
    // Pi versions install and delete code, so they also need the window's logged-in user to be an admin (the gateway's /auth/me with the window's cookies).
    // Only while the runner this app started is up and was reported ready (state "ready" ends at runnerExit): a dead runner's port may be held by another program. Not closed: the runner restarts a dead gateway after 5 s (state stays "ready"), and gives up only after the start fails and the stop wait (up to 15 s), so the gap is seconds to ~25 s; using it takes a local program on that port and a window reload.
    const fromAdmin = async (e) => { fromGateway(e); if (state !== "ready") throw new Error("서버가 켜져 있을 때만 쓸 수 있습니다."); if (!(await isAdmin(url, await e.sender.session.cookies.get({ url })))) throw new Error("관리자만 쓸 수 있습니다."); };
    ipcMain.handle("cowork:pi-versions", async (e) => { await fromAdmin(e); return pi.state(); });
    ipcMain.handle("cowork:pi-install", async (e, version) => { await fromAdmin(e); return pi.install(version); });
    ipcMain.handle("cowork:pi-remove", async (e, version) => { await fromAdmin(e); return pi.remove(version); });
    // A confirmation card waits (true): the window title gets the prefix and the taskbar flashes while the window has no focus; false, or focus, ends the flash and false restores the title.
    // Only a boolean is read; the title text never comes from the page.
    const baseTitle = win.getTitle();
    win.on("focus", () => win.flashFrame(false));
    ipcMain.handle("cowork:attention", (e, on) => {
      fromGateway(e);
      if (typeof on !== "boolean") throw new Error("잘못된 요청입니다.");
      win.setTitle(on ? `확인 필요 · ${baseTitle}` : baseTitle);
      win.flashFrame(on && !win.isFocused());
    });
    const wc = win.webContents;
    // A page that is reloaded, replaced or lost cannot say false any more: its attention ends with it. did-navigate is the main
    // frame only and not the in-page #view routing (did-navigate-in-page), so a card still open keeps the prefix there.
    const calm = () => { if (win.isDestroyed()) return; win.setTitle(baseTitle); win.flashFrame(false); };
    wc.on("did-navigate", calm);
    wc.on("render-process-gone", calm);
    win.on("page-title-updated", (e) => e.preventDefault());
    wc.setWindowOpenHandler(({ url: target }) => { openOutside(target); return { action: "deny" }; });
    wc.on("will-navigate", (e, target) => {
      const to = URL.parse(target);
      // The app shows one file: page (or its data: fallback). Comparing whole URLs misses when the data path has %, [, ], ^, {, } or a lowercase drive letter.
      if (/^(file|data):/.test(wc.getURL())) {
        e.preventDefault();
        if (target === "cowork:open-logs") shell.openPath(logDir);
        else if (target === "cowork:retry" && state === "ready") openApp();
      } else if (to?.origin === url && to.pathname === "/") return; // the web app lives on "/" and routes by #view
      else {
        e.preventDefault(); // another path of the gateway (/v1/..., /healthz) is an API answer that would leave no way back
        if (to?.origin !== url) openOutside(target);
      }
    });
    // While stopping, an unsaved admin form (beforeunload) must not keep the window, the lock and the app alive.
    wc.on("will-prevent-unload", (e) => { if (state === "stopping" || state === "stopped") e.preventDefault(); });
    win.on("close", (e) => { if (state !== "stopped") { e.preventDefault(); shutdown(); } });
    await show(startingPage(pathToFileURL(path.join(here, "pages", "splash.webp")).href));
    await boot(gateway, agent).catch((e) => { if (state === "starting") { send("timeout"); fail(String(e?.message ?? e)); runner?.stop(); } });
  }).catch((e) => {
    // No window to show it in (or none yet): never stay alive holding the single-instance lock without one.
    dialog.showErrorBox(TITLE, `앱을 시작하지 못했습니다.\n\n${e?.message ?? e}\n\n데이터 폴더: ${dataDir}`);
    app.exit(1);
  });
}

function openOutside(target) {
  if (/^(https?|mailto):$/.test(URL.parse(target)?.protocol ?? "")) shell.openExternal(target);
}
