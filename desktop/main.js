/**
 * Electron shell for Dispecerat.
 *
 * Windows:
 *   - Console: loads the Next.js web app (the dispatcher console).
 *   - Wall windows: one BrowserWindow per (wallPage × monitor), fullscreen.
 *
 * The menu "Pereți video" is built dynamically from the API: each configured
 * wall page becomes an entry; submenu offers opening it across all monitors
 * (monitor 1 shows cameras 1..N, monitor 2 the next N, ...), on the default
 * monitor (saved with the wall) or on any other display.
 *
 * Local stream proxy: the app starts stream-proxy on this PC (127.0.0.1),
 * so video goes straight from the cameras to this PC and is decoded here,
 * instead of every camera being re-encoded and relayed by the server.
 */
const path = require("path");
try { require("dotenv").config({ path: path.resolve(__dirname, "../.env") }); } catch {}

const { app, BrowserWindow, screen, Menu, dialog, shell } = require("electron");
const { fork } = require("child_process");
const fs = require("fs");

const WEB_URL = process.env.WEB_BASE_URL || "http://192.168.1.100:3000";
const TOKEN = process.env.YOLO_INGEST_TOKEN || "dev-token";
// LOCAL_STREAM_PROXY=0 → use the proxy on the server (old behaviour).
const LOCAL_PROXY = (process.env.LOCAL_STREAM_PROXY || "1") !== "0";
const LOCAL_PROXY_PORT = Number(process.env.LOCAL_STREAM_PROXY_PORT || 4011);
const LOCAL_PROXY_URL = `http://127.0.0.1:${LOCAL_PROXY_PORT}`;

const wallWindows = new Map(); // key=`${wallId}:${displayId}` → BrowserWindow
let proxyProc = null;
let quitting = false;

/** ffmpeg shipped with the app (ffmpeg-static), or the one on PATH. */
function ffmpegPath() {
  try {
    const p = require("ffmpeg-static");
    // Binaries can't run from inside app.asar; electron-builder unpacks them.
    const unpacked = p && p.replace("app.asar", "app.asar.unpacked");
    if (unpacked && fs.existsSync(unpacked)) return unpacked;
    if (p && fs.existsSync(p)) return p;
  } catch {}
  return "ffmpeg";
}

function proxyScript() {
  const candidates = [
    path.join(__dirname, "stream-proxy", "server.js"), // packaged app
    path.resolve(__dirname, "../stream-proxy/server.js"), // npm start from the repo
  ];
  return candidates.find((p) => fs.existsSync(p));
}

function startLocalProxy() {
  if (!LOCAL_PROXY || proxyProc) return;
  const script = proxyScript();
  if (!script) { console.error("[desktop] stream-proxy/server.js not found"); return; }
  proxyProc = fork(script, [], {
    env: {
      ...process.env,
      STREAM_PROXY_PORT: String(LOCAL_PROXY_PORT),
      STREAM_PROXY_HOST: "127.0.0.1",
      WEB_BASE_URL: WEB_URL,
      STREAM_PROXY_TOKEN: TOKEN,
      FFMPEG_PATH: ffmpegPath(),
    },
    stdio: "inherit",
  });
  proxyProc.on("exit", (code) => {
    console.warn(`[desktop] local stream proxy exited (${code})`);
    proxyProc = null;
    if (!quitting) setTimeout(startLocalProxy, 2000);
  });
}

function stopLocalProxy() {
  quitting = true;
  if (proxyProc) try { proxyProc.kill(); } catch {}
}

/** Wall page URL. part/parts split one wall's cameras across monitors. */
function wallUrl(wall, part = 0, parts = 1) {
  const u = new URL(`${WEB_URL}/walls/${wall.id}`);
  if (parts > 1) { u.searchParams.set("part", String(part)); u.searchParams.set("parts", String(parts)); }
  if (LOCAL_PROXY) u.searchParams.set("proxy", LOCAL_PROXY_URL);
  return u.toString();
}

function createConsoleWindow() {
  const win = new BrowserWindow({
    width: 1500,
    height: 950,
    title: "Dispecerat — Consolă",
    backgroundColor: "#0b0f17",
    webPreferences: { contextIsolation: true },
  });
  win.loadURL(WEB_URL).catch(() => win.loadFile(path.join(__dirname, "fallback.html")));
  win.webContents.on("did-fail-load", () => win.loadFile(path.join(__dirname, "fallback.html")));
  return win;
}

function openWallOnDisplay(wall, display, part = 0, parts = 1) {
  const key = `${wall.id}:${display.id}`;
  if (wallWindows.has(key)) {
    const existing = wallWindows.get(key);
    existing.loadURL(wallUrl(wall, part, parts)).catch(() => {});
    existing.focus();
    return;
  }
  const win = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    title: `${wall.name} · Monitor ${display.bounds.width}×${display.bounds.height}`,
    backgroundColor: "#000",
    fullscreen: true,
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true },
  });
  win.loadURL(wallUrl(wall, part, parts)).catch(() => win.loadFile(path.join(__dirname, "fallback.html")));
  wallWindows.set(key, win);
  win.on("closed", () => wallWindows.delete(key));
}

function openWallOnAllDisplays(wall, displays) {
  // Primary display first, then the others left to right.
  const primary = screen.getPrimaryDisplay();
  const ordered = [...displays].sort((a, b) =>
    (a.id === primary.id ? -1 : 0) - (b.id === primary.id ? -1 : 0) || a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
  ordered.forEach((d, i) => openWallOnDisplay(wall, d, i, ordered.length));
}

async function fetchWalls() {
  try {
    const r = await fetch(`${WEB_URL}/api/walls/public`, { headers: { "x-yolo-token": TOKEN } });
    if (!r.ok) return [];
    return await r.json();
  } catch (e) {
    console.error("fetchWalls failed", e.message);
    return [];
  }
}

async function buildMenu() {
  const displays = screen.getAllDisplays();
  const walls = await fetchWalls();

  const wallMenu = walls.length === 0
    ? [{ label: "Niciun perete configurat — creează unul în UI", enabled: false }]
    : walls.map(w => {
        const defaultDisp = displays[w.monitor] || displays[0];
        return {
          label: w.name,
          submenu: [
            {
              label: `▶ Deschide pe toate monitoarele (${displays.length} × ${w.cols * w.rows} = ${displays.length * w.cols * w.rows} camere)`,
              accelerator: walls[0] === w ? "CmdOrCtrl+Shift+W" : undefined,
              click: () => openWallOnAllDisplays(w, displays),
            },
            {
              label: `Deschide pe monitorul implicit (#${w.monitor + 1})`,
              click: () => openWallOnDisplay(w, defaultDisp),
            },
            { type: "separator" },
            ...displays.map((d, i) => ({
              label: `Monitor #${i + 1} (${d.bounds.width}×${d.bounds.height})${i === w.monitor ? " — implicit" : ""}`,
              click: () => openWallOnDisplay(w, d),
            })),
          ],
        };
      });

  const template = [
    {
      label: "Dispecerat",
      submenu: [
        { label: "Despre", click: () => dialog.showMessageBox({ message: "Dispecerat\nInterguard Group\nv0.1.0" }) },
        { type: "separator" },
        { role: "reload" }, { role: "toggleDevTools" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "Pereți video",
      submenu: [
        {
          label: `Reîncarcă lista pereților (${walls.length})`,
          accelerator: "CmdOrCtrl+R",
          click: () => buildMenu(),
        },
        { type: "separator" },
        ...wallMenu,
        { type: "separator" },
        {
          label: "Închide toate ferestrele Wall",
          click: () => { for (const w of wallWindows.values()) try { w.close(); } catch {} wallWindows.clear(); },
        },
        { type: "separator" },
        {
          label: "Configurare pereți (UI)",
          click: () => shell.openExternal(`${WEB_URL}/walls`),
        },
      ],
    },
    {
      label: "Vizualizare",
      submenu: [{ role: "togglefullscreen" }, { role: "zoomIn" }, { role: "zoomOut" }, { role: "resetZoom" }],
    },
    {
      label: "Help",
      submenu: [{ label: "Deschide consola în browser", click: () => shell.openExternal(WEB_URL) }],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(async () => {
  startLocalProxy();
  createConsoleWindow();
  await buildMenu();
  // Auto-refresh wall list every 60s so newly created walls show up.
  setInterval(() => buildMenu().catch(() => {}), 60000);
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createConsoleWindow(); });
});

app.on("before-quit", stopLocalProxy);
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });

// ---------------------------------------------------------------------------
// Heartbeat: every 30 s this PC reports itself to the server, so the
// dispatcher console (/system) can show which PCs are online, how many wall
// windows they have open and how many camera streams their local proxy runs.
// ---------------------------------------------------------------------------
const os = require("os");
const HEARTBEAT_MS = Number(process.env.PC_HEARTBEAT_MS || 30000);
const LOCAL_PROXY_HEALTH = process.env.LOCAL_PROXY_HEALTH || "http://127.0.0.1:4011/healthz";

// While the server doesn't answer (3 heartbeats in a row) or no AI server
// runs detection, the cameras of the walls open here are recorded locally.
const { LocalRecorder } = require("./recorder");
const RECORD_WHEN_NO_AI = process.env.RECORD_WHEN_NO_AI !== "0";
let recorder = null;
let failures = 0;
let okInRow = 0;

function getRecorder() {
  if (!recorder) {
    recorder = new LocalRecorder({
      dir: process.env.RECORD_DIR || path.join(app.getPath("userData"), "inregistrari"),
      keepHours: Number(process.env.RECORD_KEEP_HOURS || 24),
      maxGB: Number(process.env.RECORD_MAX_GB || 50),
      substream: process.env.RECORD_STREAM !== "main",
    });
  }
  return recorder;
}

function notify(title, body, onClick) {
  try {
    const { Notification } = require("electron");
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body });
    if (onClick) n.on("click", onClick);
    n.show();
  } catch {}
}

function updateLocalRecording(serverOk, detectionRuns) {
  const rec = getRecorder();
  const down = !serverOk ? failures >= 3 : (RECORD_WHEN_NO_AI && detectionRuns === false);
  if (down && !rec.active) {
    const n = rec.start();
    notify("Dispecerat: înregistrare locală pornită",
      `${serverOk ? "Niciun server AI activ" : "Serverul nu răspunde"} — înregistrez ${n} camere pe acest PC.`,
      () => shell.openPath(rec.dir));
  } else if (!down && rec.active && okInRow >= 2) {
    rec.stop();
    notify("Dispecerat: serverul a revenit", "Înregistrarea locală s-a oprit. Fișierele rămân în folderul de înregistrări.",
      () => shell.openPath(rec.dir));
  }
}

async function sendHeartbeat() {
  let proxyStreams = null;
  try {
    const r = await fetch(LOCAL_PROXY_HEALTH, { signal: AbortSignal.timeout(2000) });
    if (r.ok) proxyStreams = (await r.json()).active ?? null;
  } catch {}
  const rec = getRecorder();
  const walls = [...new Set([...wallWindows.keys()].map(k => k.split(":")[0]))];
  const body = {
    name: os.hostname(),
    version: app.getVersion(),
    info: {
      displays: screen.getAllDisplays().length,
      wallWindows: wallWindows.size,
      walls,
      proxyStreams,
      localRecording: rec.active ? rec.procs.size : 0,
      platform: `${process.platform} ${os.release()}`,
    },
  };
  let answer = null;
  try {
    const r = await fetch(`${WEB_URL}/api/integrations/pc-heartbeat`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-yolo-token": TOKEN },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    if (r.ok) answer = await r.json();
  } catch {}
  if (answer) {
    failures = 0;
    okInRow++;
    // Only replace the cached list while walls are open, so closing the
    // windows doesn't empty what to record.
    if (walls.length && Array.isArray(answer.record)) rec.setCameras(answer.record);
  } else {
    failures++;
    okInRow = 0;
  }
  updateLocalRecording(!!answer, answer?.detection);
}

app.whenReady().then(() => {
  sendHeartbeat();
  setInterval(sendHeartbeat, HEARTBEAT_MS);
});

app.on("before-quit", () => { try { recorder?.stop(); } catch {} });
