import path from "path";

// Folders where the YOLO worker writes snapshots and event clips.
// The worker and the web app run on the same server.
export const SNAPSHOTS_DIR = process.env.YOLO_SNAPSHOTS_DIR
  ? path.resolve(process.env.YOLO_SNAPSHOTS_DIR)
  : path.resolve(process.cwd(), "yolo-worker", "snapshots");

export const CLIPS_DIR = process.env.YOLO_CLIPS_DIR
  ? path.resolve(process.env.YOLO_CLIPS_DIR)
  : path.resolve(process.cwd(), "yolo-worker", "clips");

// Site plan images uploaded from the map page.
export const MAPS_DIR = process.env.MAPS_DIR
  ? path.resolve(process.env.MAPS_DIR)
  : path.resolve(process.cwd(), "data", "maps");

// Talk-down messages uploaded in Setări.
export const AUDIO_DIR = process.env.AUDIO_DIR
  ? path.resolve(process.env.AUDIO_DIR)
  : path.resolve(process.cwd(), "data", "audio");

/** File name of a path stored by the worker (Windows or POSIX separators). */
export function baseName(p?: string | null): string | null {
  const name = p?.split(/[/\\]/).pop();
  return name || null;
}

export function snapshotUrl(p?: string | null): string | null {
  const n = baseName(p);
  return n ? `/api/snapshots/${encodeURIComponent(n)}` : null;
}

export function clipUrl(p?: string | null): string | null {
  const n = baseName(p);
  return n ? `/api/clips/${encodeURIComponent(n)}` : null;
}

/** Absolute path inside `dir` for a safe file name, or null. */
export function safeFile(dir: string, name: string, ext: RegExp): string | null {
  if (!/^[A-Za-z0-9._-]+$/.test(name) || !ext.test(name)) return null;
  const full = path.join(dir, name);
  return full.startsWith(dir + path.sep) ? full : null;
}
