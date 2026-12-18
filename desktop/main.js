/**
 * Electron shell for Dispecerat.
 *
 * Windows:
 *   - Console: loads the Next.js web app (the dispatcher console).
 *   - Wall windows: one BrowserWindow per (wallPage × monitor), fullscreen.
 *
 * The menu "Pereți video" is built dynamically from the API: each configured
 * wall page becomes an entry; submenu offers opening on the default monitor
 * (saved with the wall) or any other available display.
 */
const path = require("path");
try { require("dotenv").config({ path: path.resolve(__dirname, "../.env") }); } catch {}

const { app, BrowserWindow, screen, Menu, dialog, shell } = require("electron");

const WEB_URL = process.env.WEB_BASE_URL || "http://192.168.1.100:3000";
const TOKEN = process.env.YOLO_INGEST_TOKEN || "dev-token";

const wallWindows = new Map(); // key=`${wallId}:${displayId}` → BrowserWindow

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

function openWallOnDisplay(wall, display) {
  const key = `${wall.id}:${display.id}`;
  if (wallWindows.has(key)) { wallWindows.get(key).focus(); return; }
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
  win.loadURL(`${WEB_URL}/walls/${wall.id}`).catch(() => win.loadFile(path.join(__dirname, "fallback.html")));
  wallWindows.set(key, win);
  win.on("closed", () => wallWindows.delete(key));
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
              label: `▶ Deschide pe monitorul implicit (#${w.monitor + 1})`,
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
  createConsoleWindow();
  await buildMenu();
  // Auto-refresh wall list every 60s so newly created walls show up.
  setInterval(() => buildMenu().catch(() => {}), 60000);
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createConsoleWindow(); });
});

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
