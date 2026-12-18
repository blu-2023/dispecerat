/**
 * Local recording on the dispatcher PC while the server is down.
 *
 * The server tells the PC (heartbeat answer) which cameras are on the walls
 * open here; the list is cached on disk. When the server stops answering
 * (or no AI server runs detection), every one of those cameras is recorded
 * with ffmpeg (stream copy, no re-encoding) in 5-minute MP4 files under
 * <userData>/inregistrari/<camera>/, until the server is back. Old files are
 * deleted (RECORD_KEEP_HOURS, RECORD_MAX_GB).
 */
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

function findFfmpeg() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  try {
    const p = require("ffmpeg-static"); // bundled with the app when present
    if (p) return p.replace("app.asar", "app.asar.unpacked");
  } catch {}
  return "ffmpeg";
}

/** Same substream rules as the stream proxy / AI server. */
function substreamUrl(url) {
  let u = url;
  if (/\/Streaming\/Channels\/\d+01\b/i.test(u)) return u.replace(/(\/Streaming\/Channels\/\d+)01\b/i, "$102");
  if (/\/cam\/realmonitor/i.test(u)) {
    if (/subtype=\d/i.test(u)) return u.replace(/subtype=\d/i, "subtype=1");
    return u + (u.includes("?") ? "&" : "?") + "subtype=1";
  }
  if (/axis-media\/media\.amp/i.test(u) && !/resolution=/i.test(u)) {
    return u + (u.includes("?") ? "&" : "?") + "resolution=640x360";
  }
  return u;
}

const safe = (s) => String(s).replace(/[^\w.-]+/g, "_").slice(0, 60);

class LocalRecorder {
  constructor({ dir, ffmpeg = findFfmpeg(), keepHours = 24, maxGB = 50, substream = true, segmentSeconds = 300, log = console.log, spawnFn = spawn }) {
    Object.assign(this, { dir, ffmpeg, keepHours, maxGB, substream, segmentSeconds, log, spawnFn });
    this.cameras = [];
    this.procs = new Map(); // cameraId -> child
    this.active = false;
    fs.mkdirSync(dir, { recursive: true });
    this.cacheFile = path.join(dir, "cameras.json");
    try { this.cameras = JSON.parse(fs.readFileSync(this.cacheFile, "utf8")); } catch {}
  }

  /** From the heartbeat answer: [{ id, name, rtspUrl }]. Cached for when the server is gone. */
  setCameras(list) {
    if (!Array.isArray(list)) return;
    const clean = list.filter(c => c && c.id && c.rtspUrl);
    if (JSON.stringify(clean) === JSON.stringify(this.cameras)) return;
    this.cameras = clean;
    try { fs.writeFileSync(this.cacheFile, JSON.stringify(clean)); } catch {}
    if (this.active) this._sync();
  }

  start() {
    if (this.active) return 0;
    this.active = true;
    this._sync();
    this.cleanup();
    this._timer = setInterval(() => this.cleanup(), 10 * 60 * 1000);
    this.log(`local recording ON: ${this.cameras.length} camera(s) → ${this.dir}`);
    return this.cameras.length;
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    clearInterval(this._timer);
    for (const child of this.procs.values()) { try { child.kill("SIGINT"); } catch {} }
    this.procs.clear();
    this.log("local recording OFF");
  }

  args(cam) {
    const url = this.substream ? substreamUrl(cam.rtspUrl) : cam.rtspUrl;
    const camDir = path.join(this.dir, safe(cam.name || cam.id));
    fs.mkdirSync(camDir, { recursive: true });
    return [
      "-hide_banner", "-loglevel", "error",
      ...(url.startsWith("rtsp://") ? ["-rtsp_transport", "tcp"] : []),
      "-i", url,
      "-map", "0:v:0", "-map", "0:a?", "-c", "copy",
      "-f", "segment", "-segment_time", String(this.segmentSeconds), "-reset_timestamps", "1",
      "-segment_format", "mp4", "-segment_format_options", "movflags=+frag_keyframe+empty_moov",
      "-strftime", "1", path.join(camDir, "%Y%m%d-%H%M%S.mp4"),
    ];
  }

  _sync() {
    const wanted = new Map(this.cameras.map(c => [c.id, c]));
    for (const [id, child] of this.procs) {
      if (!wanted.has(id)) { try { child.kill("SIGINT"); } catch {} this.procs.delete(id); }
    }
    for (const cam of wanted.values()) if (!this.procs.has(cam.id)) this._spawn(cam);
  }

  _spawn(cam) {
    if (!this.active) return;
    const child = this.spawnFn(this.ffmpeg, this.args(cam), { stdio: ["ignore", "ignore", "pipe"] });
    this.procs.set(cam.id, child);
    child.stderr?.on("data", (d) => this.log(`[rec ${cam.name || cam.id}] ${String(d).trim()}`));
    child.on("exit", () => {
      if (this.procs.get(cam.id) !== child) return;
      this.procs.delete(cam.id);
      // camera unreachable / stream dropped: try again while still recording
      if (this.active) setTimeout(() => { if (this.active && !this.procs.has(cam.id)) this._spawn(cam); }, 5000);
    });
    child.on("error", (e) => this.log(`[rec ${cam.name || cam.id}] ${e.message}`));
  }

  /** Delete recordings older than keepHours, then the oldest until under maxGB. */
  cleanup(now = Date.now()) {
    const files = [];
    for (const d of fs.readdirSync(this.dir, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      for (const f of fs.readdirSync(path.join(this.dir, d.name))) {
        if (!f.endsWith(".mp4")) continue;
        const p = path.join(this.dir, d.name, f);
        try { const st = fs.statSync(p); files.push({ p, t: st.mtimeMs, size: st.size }); } catch {}
      }
    }
    files.sort((a, b) => a.t - b.t);
    let total = files.reduce((s, f) => s + f.size, 0);
    const limit = this.maxGB * 1024 ** 3;
    let removed = 0;
    for (const f of files) {
      if (now - f.t > this.keepHours * 3600 * 1000 || total > limit) {
        try { fs.unlinkSync(f.p); total -= f.size; removed++; } catch {}
      }
    }
    return removed;
  }
}

module.exports = { LocalRecorder, substreamUrl };
