import { app, BrowserWindow, Menu, shell } from "electron";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runtimeLayout } from "./lib/layout.mjs";
import { failedPage, startingPage, tailOf } from "./lib/pages.mjs";
import { pickPorts } from "./lib/ports.mjs";
import { waitReady } from "./lib/readiness.mjs";
import { startRunner } from "./lib/runner.mjs";
import { gatewayUrl, ownedSettings, setKeys } from "./lib/settings.mjs";
import { next } from "./lib/state.mjs";

const TITLE = "MAGENTA Cowork";
const READY_TIMEOUT_MS = 120_000;
const dataDir = path.resolve(process.env.MAGENTA_COWORK_DATA || path.join(process.env.LOCALAPPDATA ?? app.getPath("home"), "MagentaCowork"));
const logDir = path.join(dataDir, "logs");
const runnerLog = path.join(logDir, "runner.log");
mkdirSync(logDir, { recursive: true });
app.setPath("userData", path.join(dataDir, "electron")); // before ready: later, Electron makes an empty folder under %APPDATA%

/** @type {import("./lib/state.mjs").State} */
let state = "starting";
/** @type {ReturnType<typeof startRunner> | undefined} */
let runner;
/** @type {BrowserWindow | undefined} */
let win;
let shuttingDown;
const send = (event) => { state = next(state, event); };

function fail(reason) {
  win?.loadURL(failedPage(reason, tailOf(runnerLog)));
}

async function shutdown() {
  shuttingDown ??= (async () => {
    send("close");
    await runner?.stop();
    send("stopped");
    app.quit();
  })();
  return shuttingDown;
}

async function boot(url, gatewayPort, agentPort) {
  const { nodeExe, platformDir } = runtimeLayout({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, repoDir: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..") });
  const envFile = path.join(dataDir, "cowork.env");
  if (!existsSync(envFile)) copyFileSync(path.join(platformDir, "single-node.env.example"), envFile);
  writeFileSync(envFile, setKeys(readFileSync(envFile, "utf8"), ownedSettings(dataDir, gatewayPort, agentPort)));
  runner = startRunner({ nodeExe, platformDir, envFile, logFile: runnerLog, cwd: dataDir });
  runner.exited.then(({ code, signal }) => {
    const before = state;
    send("runnerExit");
    if (state === "failed" && before !== "failed") fail(`서버 프로그램이 끝났습니다(${code ?? signal}).`);
  });
  const result = await waitReady({ gatewayPort, agentPort, timeoutMs: READY_TIMEOUT_MS, runnerGone: () => runner?.exit() != null });
  if (result === "ready") { send("ready"); if (state === "ready") await win?.loadURL(url); }
  else if (result === "timeout") { send("timeout"); fail(`${READY_TIMEOUT_MS / 1000}초 안에 서버가 준비되지 않았습니다.`); runner.stop(); }
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => { if (win?.isMinimized()) win.restore(); win?.focus(); });
  app.on("before-quit", (e) => { if (state !== "stopped") { e.preventDefault(); shutdown(); } });
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    const { gateway, agent } = await pickPorts(47080, 47081);
    const url = gatewayUrl(gateway);
    win = new BrowserWindow({ title: TITLE, width: 1280, height: 860, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
    const wc = win.webContents;
    win.on("page-title-updated", (e) => e.preventDefault());
    wc.setWindowOpenHandler(({ url: target }) => { openOutside(target); return { action: "deny" }; });
    wc.on("will-navigate", (e, target) => {
      if (target === "cowork:open-logs" && wc.getURL().startsWith("data:")) { e.preventDefault(); shell.openPath(logDir); }
      else if (new URL(target).origin !== url) { e.preventDefault(); openOutside(target); }
    });
    win.on("close", (e) => { if (state !== "stopped") { e.preventDefault(); shutdown(); } });
    await win.loadURL(startingPage());
    await boot(url, gateway, agent).catch((e) => { send("timeout"); fail(String(e?.message ?? e)); runner?.stop(); });
  });
}

function openOutside(target) {
  if (/^https?:$/.test(new URL(target).protocol)) shell.openExternal(target);
}
