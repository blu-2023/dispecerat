/**
 * Stream proxy: RTSP → MPEG-TS over WebSocket (preferred) or HTTP.
 *
 * For each (cameraId, mode), spawn one ffmpeg process that reads the RTSP
 * source and writes MPEG-TS. The output is fanned out to all connected
 * clients (WebSocket frames or HTTP response).
 *
 * Modes: wall (tile, camera substream), focus (one camera in HD), default.
 * H.264 sources are copied without re-encoding (STREAM_COPY=1, default);
 * H.265 sources are re-encoded to H.264 because browsers can't play them.
 *
 * Runs on each dispatcher PC (started by the desktop app, bound to
 * 127.0.0.1), so video goes camera → PC directly and never through the
 * central server. It can still run on a server for browser-only use.
 *
 * Browser (jsmpeg) connects to:
 *    ws://host:PORT/ws/{cameraId}       (preferred — fewer issues with chunking)
 *    http://host:PORT/stream/{cameraId} (fallback)
 */
const http = require("http");
const { spawn } = require("child_process");
const { WebSocketServer } = require("ws");

const PORT = Number(process.env.STREAM_PROXY_PORT || 4011);
// The desktop app passes the ffmpeg bundled with it; on a server, ffmpeg on PATH.
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
// 127.0.0.1 when the proxy runs on the dispatcher PC itself.
const HOST = process.env.STREAM_PROXY_HOST || "0.0.0.0";
const WEB = process.env.WEB_BASE_URL || "http://127.0.0.1:3000";
const TOKEN = process.env.STREAM_PROXY_TOKEN || process.env.YOLO_INGEST_TOKEN || "";

// key = `${cameraId}|${mode}` -> { ff, rtspUrl, clients: Set<{type,res|ws}> }
// The same camera can run once per mode: the wall tile (small) and the
// focus view (HD) need different encodes, so they must not share a process.
const procs = new Map();
const MODES = new Set(["default", "wall", "focus"]);
const USE_SUBSTREAM = (process.env.STREAM_WALL_SUBSTREAM || "1") !== "0";

function procKey(cameraId, mode) { return `${cameraId}|${mode}`; }

function normalizeMode(mode) { return MODES.has(mode) ? mode : "default"; }

/**
 * Wall tiles are small, so ask the camera for its substream when the URL
 * follows a known vendor pattern. This saves camera bandwidth and server
 * decode CPU. Unknown URLs are returned unchanged.
 *   Hikvision: /Streaming/Channels/101 -> 102 (also /ISAPI/Streaming/channels/)
 *   Dahua:     /cam/realmonitor?channel=1&subtype=0 -> subtype=1
 *   Axis:      /axis-media/media.amp -> ...&resolution=640x360&fps=10
 *              (Axis encodes the requested size on the fly)
 */
function toSubstreamUrl(rtspUrl) {
  if (!rtspUrl) return rtspUrl;
  const hik = rtspUrl.replace(/(\/Streaming\/Channels\/\d+?)01(\b|$)/i, "$102$2");
  if (hik !== rtspUrl) return hik;
  if (/\/cam\/realmonitor/i.test(rtspUrl)) {
    return /subtype=\d/i.test(rtspUrl)
      ? rtspUrl.replace(/subtype=\d/i, "subtype=1")
      : rtspUrl + (rtspUrl.includes("?") ? "&" : "?") + "subtype=1";
  }
  if (/\/axis-media\/media\.amp/i.test(rtspUrl) && !/[?&]resolution=/i.test(rtspUrl)) {
    const size = process.env.STREAM_AXIS_WALL_RESOLUTION || "640x360";
    return rtspUrl + (rtspUrl.includes("?") ? "&" : "?") + `resolution=${size}&fps=10`;
  }
  return rtspUrl;
}
const cameraCache = new Map(); // cameraId -> rtspUrl
let cacheLoaded = 0;

async function loadCameras() {
  try {
    const r = await fetch(`${WEB}/api/cameras/public`, {
      headers: TOKEN ? { "x-stream-token": TOKEN, "x-yolo-token": TOKEN } : {},
    });
    if (r.ok) {
      const list = await r.json();
      cameraCache.clear();
      for (const c of list) cameraCache.set(c.id, c.rtspUrl);
      cacheLoaded = Date.now();
      console.log(`[proxy] loaded ${list.length} cameras from web`);
    } else {
      console.warn(`[proxy] cameras endpoint returned ${r.status}`);
    }
  } catch (e) {
    console.warn(`[proxy] could not load cameras (${e.message}). Will accept ?rtsp= param.`);
  }
}

// Codec seen per source URL ("h264", "hevc", ...). Filled from ffmpeg's stderr.
const codecByUrl = new Map();
// STREAM_COPY=1 (default): forward the camera's H.264 as-is, no re-encode.
// The browser decodes it on the PC's GPU. Re-encoding every camera with
// libx264 on one machine is what made the old setup stutter.
const STREAM_COPY = (process.env.STREAM_COPY || "1") !== "0";

function encodeProfile(mode) {
  if (mode === "wall") {
    // Many tiles → small + low bandwidth
    return {
      scale: process.env.STREAM_SCALE_WALL || "scale=480:-2",
      fps: process.env.STREAM_FPS_WALL || "10",
      bitrate: process.env.STREAM_BITRATE_WALL || "150k",
      gop: process.env.STREAM_GOP_WALL || "20",
      level: "3.1",
    };
  }
  if (mode === "focus") {
    // One camera brought to the front (double-click or alert): HD.
    return {
      scale: process.env.STREAM_SCALE_FOCUS || "scale='min(1920,iw)':-2",
      fps: process.env.STREAM_FPS_FOCUS || "20",
      bitrate: process.env.STREAM_BITRATE_FOCUS || "2000k",
      gop: process.env.STREAM_GOP_FOCUS || "20",
      level: "4.1",
    };
  }
  return {
    scale: process.env.STREAM_SCALE || "scale=854:-2",
    fps: process.env.STREAM_FPS || "15",
    bitrate: process.env.STREAM_BITRATE || "500k",
    gop: process.env.STREAM_GOP || "30",
    level: "3.1",
  };
}

function ffmpegArgs(rtspUrl, mode, copy) {
  const input = [
    ...(/^rtsps?:/i.test(rtspUrl) ? ["-rtsp_transport", "tcp"] : []),
    "-fflags", "+genpts+nobuffer",
    "-flags", "low_delay",
    "-i", rtspUrl,
    "-map", "0:v:0",
    "-an",
  ];
  const output = ["-f", "mpegts", "-muxdelay", "0.001", "-muxpreload", "0.001", "-"];
  if (copy) return [...input, "-c:v", "copy", ...output];
  // H.264 in MPEG-TS over WebSocket → browser decodes natively via mpegts.js + MSE.
  // libx264 ultrafast + zerolatency tuning trades small CPU for low latency.
  const p = encodeProfile(mode);
  return [
    ...input,
    "-vf", `fps=${p.fps},${p.scale}`,
    "-codec:v", "libx264",
    "-preset", "ultrafast",
    "-tune", "zerolatency",
    "-profile:v", "baseline",
    "-level", p.level,
    "-pix_fmt", "yuv420p",
    "-b:v", p.bitrate,
    "-maxrate", p.bitrate,
    "-bufsize", "1M",
    "-g", p.gop,            // keyframe interval
    "-keyint_min", p.gop,
    "-sc_threshold", "0", // disable scene-change keyframes (more predictable)
    "-bf", "0",
    ...output,
  ];
}

function startCamera(cameraId, rtspUrl, mode = "default", inheritedClients = null) {
  const key = procKey(cameraId, mode);
  if (procs.has(key)) return procs.get(key);
  const sourceUrl = mode === "wall" && USE_SUBSTREAM ? toSubstreamUrl(rtspUrl) : rtspUrl;
  const known = codecByUrl.get(sourceUrl);
  const copy = STREAM_COPY && (known === undefined || known === "h264");
  console.log(`[proxy] starting ffmpeg for ${cameraId} (mode=${mode}, ${copy ? "copy" : "transcode"})`);

  const ff = spawn(FFMPEG, ffmpegArgs(sourceUrl, mode, copy), { stdio: ["ignore", "pipe", "pipe"] });

  const entry = { key, ff, rtspUrl, mode, copy, clients: inheritedClients || new Set() };
  procs.set(key, entry);

  ff.stdout.on("data", (chunk) => {
    for (const c of entry.clients) {
      try {
        if (c.type === "ws") c.ws.send(chunk, { binary: true });
        else c.res.write(chunk);
      } catch {}
    }
  });
  let stderrBuf = "";
  ff.stderr.on("data", (c) => {
    stderrBuf += c.toString();
    if (!codecByUrl.has(sourceUrl)) {
      const m = stderrBuf.match(/Stream #\d+:\d+[^\n]*Video: (\w+)/);
      if (m) {
        codecByUrl.set(sourceUrl, m[1]);
        // Browsers can't play H.265 through MSE reliably: switch this
        // camera to re-encoding, keeping the connected clients.
        if (copy && m[1] !== "h264") {
          console.log(`[proxy] ${cameraId} is ${m[1]}, switching to transcode`);
          entry.restart = true;
          try { ff.kill("SIGTERM"); } catch {}
        }
      }
    }
    if (stderrBuf.length > 4000) stderrBuf = stderrBuf.slice(-2000);
  });
  ff.on("exit", (code) => {
    if (procs.get(key) === entry) procs.delete(key);
    if (entry.restart && entry.clients.size > 0) {
      startCamera(cameraId, rtspUrl, mode, entry.clients);
      return;
    }
    console.log(`[proxy] ffmpeg exit ${cameraId} code=${code} stderr=${stderrBuf.slice(-300)}`);
    for (const c of entry.clients) {
      try {
        if (c.type === "ws") c.ws.close();
        else c.res.end();
      } catch {}
    }
  });

  // If no client connects within 30s, kill the process to save CPU.
  setTimeout(() => {
    if (entry.clients.size === 0 && procs.get(key) === entry) {
      try { entry.ff.kill("SIGTERM"); } catch {}
      procs.delete(key);
    }
  }, 30000);

  return entry;
}

async function ensureCameraStarted(cameraId, fallbackRtsp, mode = "default") {
  mode = normalizeMode(mode);
  const key = procKey(cameraId, mode);
  if (procs.has(key)) return procs.get(key);
  let rtspUrl = fallbackRtsp || cameraCache.get(cameraId);
  if (!rtspUrl && Date.now() - cacheLoaded > 60000) {
    await loadCameras();
    rtspUrl = cameraCache.get(cameraId);
  }
  if (!rtspUrl) return null;
  return startCamera(cameraId, rtspUrl, mode);
}

// ---- HTTP server ----
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  // CORS preflight
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    res.end();
    return;
  }

  if (url.pathname === "/healthz") {
    res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
    res.end(JSON.stringify({ ok: true, active: procs.size, cached: cameraCache.size }));
    return;
  }

  const m = url.pathname.match(/^\/stream\/([^/]+)$/);
  if (!m) { res.writeHead(404); res.end("not found"); return; }
  const cameraId = decodeURIComponent(m[1]);
  const mode = url.searchParams.get("mode") || "default";
  const entry = await ensureCameraStarted(cameraId, url.searchParams.get("rtsp"), mode);
  if (!entry) { res.writeHead(404); res.end("camera not found"); return; }

  res.writeHead(200, {
    "Content-Type": "video/mp2t",
    "Cache-Control": "no-cache",
    "Connection": "keep-alive",
    "Access-Control-Allow-Origin": "*",
  });
  const client = { type: "http", res };
  entry.clients.add(client);
  req.on("close", () => {
    entry.clients.delete(client);
    setTimeout(() => {
      if (entry.clients.size === 0 && procs.get(entry.key) === entry) {
        try { entry.ff.kill("SIGTERM"); } catch {}
        procs.delete(entry.key);
      }
    }, 10000);
  });
});

// ---- WebSocket server (preferred for jsmpeg) ----
const wss = new WebSocketServer({ noServer: true });
server.on("upgrade", async (req, socket, head) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const m = url.pathname.match(/^\/ws\/([^/]+)$/);
  if (!m) { socket.destroy(); return; }
  const cameraId = decodeURIComponent(m[1]);
  const mode = url.searchParams.get("mode") || "default";
  const entry = await ensureCameraStarted(cameraId, url.searchParams.get("rtsp"), mode);
  if (!entry) { socket.destroy(); return; }

  wss.handleUpgrade(req, socket, head, (ws) => {
    const client = { type: "ws", ws };
    entry.clients.add(client);
    console.log(`[proxy] ws client + ${cameraId} (total: ${entry.clients.size})`);
    ws.on("close", () => {
      entry.clients.delete(client);
      console.log(`[proxy] ws client - ${cameraId} (remaining: ${entry.clients.size})`);
      setTimeout(() => {
        if (entry.clients.size === 0 && procs.get(entry.key) === entry) {
          try { entry.ff.kill("SIGTERM"); } catch {}
          procs.delete(entry.key);
        }
      }, 10000);
    });
    ws.on("error", () => {});
  });
});

loadCameras().finally(() => {
  server.listen(PORT, HOST, () => {
    console.log(`[proxy] listening on http://0.0.0.0:${PORT}`);
    console.log(`[proxy] websocket: ws://0.0.0.0:${PORT}/ws/{cameraId}`);
    console.log(`[proxy] http:      http://0.0.0.0:${PORT}/stream/{cameraId}`);
  });
});

process.on("SIGTERM", () => { for (const e of procs.values()) try { e.ff.kill("SIGTERM"); } catch {}; process.exit(0); });
process.on("SIGINT",  () => { for (const e of procs.values()) try { e.ff.kill("SIGTERM"); } catch {}; process.exit(0); });
