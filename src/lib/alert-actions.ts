// What happens on an alert besides the notification: a PTZ camera goes to a
// preset and follows the target, and/or a talk-down message is played.
// Executed by the YOLO worker (yolo-worker/responder.py); keep in sync.

export const VENDORS = ["hikvision", "dahua", "axis"] as const;
export type Vendor = (typeof VENDORS)[number];
export const VENDOR_LABEL: Record<Vendor, string> = { hikvision: "Hikvision", dahua: "Dahua", axis: "Axis" };

export type PtzAction = {
  cameraId: string;
  preset: number | null;
  track: boolean;
  trackSeconds: number;
  returnPreset: number | null;
  zoom: boolean;
};

export type TalkdownAction = {
  mode: "off" | "auto" | "manual";
  target: "self" | "camera" | "url";
  cameraId?: string;
  url?: string;
  vendor?: Vendor;
  repeat: number;
};

export type AlertActions = { ptz?: PtzAction; talkdown?: TalkdownAction };

export function isVendor(v: unknown): v is Vendor {
  return typeof v === "string" && (VENDORS as readonly string[]).includes(v);
}

/** Vendor from the usual RTSP paths (same rules as the worker). */
export function guessVendor(rtspUrl?: string | null): Vendor | null {
  const u = (rtspUrl || "").toLowerCase();
  if (u.includes("/streaming/channels") || u.includes("/isapi")) return "hikvision";
  if (u.includes("/cam/realmonitor")) return "dahua";
  if (u.includes("axis-media") || u.includes("/axis-cgi")) return "axis";
  return null;
}

function int(v: unknown, min: number, max: number): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`valoare între ${min} și ${max}`);
  return n;
}

/**
 * Validates alert actions from a request. `cameraIds` = cameras of the same
 * organization (a PTZ or speaker must be one of them). Returns null for
 * "nothing". Throws with a Romanian message on bad input.
 */
export function normalizeAlertActions(input: unknown, cameraIds: Set<string>, selfId: string): AlertActions | null {
  if (input == null || input === "") return null;
  const a = (typeof input === "string" ? JSON.parse(input) : input) as Record<string, unknown>;
  if (typeof a !== "object" || Array.isArray(a)) throw new Error("acțiuni invalide");
  const out: AlertActions = {};

  const p = a.ptz as Record<string, unknown> | null | undefined;
  if (p && p.cameraId) {
    const cameraId = String(p.cameraId);
    if (!cameraIds.has(cameraId)) throw new Error("camera PTZ nu există");
    let preset: number | null, returnPreset: number | null, trackSeconds: number | null;
    try { preset = int(p.preset, 1, 300); } catch { throw new Error("presetul PTZ: număr între 1 și 300"); }
    try { returnPreset = int(p.returnPreset, 1, 300); } catch { throw new Error("presetul de revenire: număr între 1 și 300"); }
    try { trackSeconds = int(p.trackSeconds, 5, 600); } catch { throw new Error("durata urmăririi: între 5 și 600 s"); }
    const track = Boolean(p.track);
    if (!preset && !track) throw new Error("PTZ: alege un preset sau urmărirea");
    out.ptz = { cameraId, preset, track, trackSeconds: trackSeconds ?? 60, returnPreset, zoom: p.zoom !== false };
  }

  const t = a.talkdown as Record<string, unknown> | null | undefined;
  if (t && t.mode && t.mode !== "off") {
    if (t.mode !== "auto" && t.mode !== "manual") throw new Error("avertizare: mod invalid");
    const target = t.target === "camera" || t.target === "url" ? t.target : "self";
    let repeat: number | null;
    try { repeat = int(t.repeat, 1, 5); } catch { throw new Error("repetări: între 1 și 5"); }
    const td: TalkdownAction = { mode: t.mode, target, repeat: repeat ?? 1 };
    if (target === "camera") {
      const id = String(t.cameraId || "");
      if (!cameraIds.has(id) || id === selfId) throw new Error("alege camera cu difuzor");
      td.cameraId = id;
    }
    if (target === "url") {
      let u: URL;
      try { u = new URL(String(t.url || "")); } catch { throw new Error("adresa goarnei: ex. http://user:parola@192.168.1.50"); }
      if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("adresa goarnei trebuie să înceapă cu http://");
      if (!isVendor(t.vendor)) throw new Error("alege producătorul goarnei");
      td.url = u.toString().replace(/\/$/, "");
      td.vendor = t.vendor;
    }
    out.talkdown = td;
  }
  return out.ptz || out.talkdown ? out : null;
}
