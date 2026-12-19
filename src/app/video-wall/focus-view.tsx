"use client";

import { useEffect, useRef, useState } from "react";
import { createLivePlayer, proxyWsUrl, type MpegtsPlayer } from "./stream";

export type FocusTarget = {
  cameraId: string;
  name: string;
  siteLabel: string;
  // Set when the camera was brought to the front by a detection.
  alertLabel?: string;
  since: number;
};

/**
 * One camera over the whole window, on the HD ("focus") stream.
 * Opened by double-clicking a tile or automatically on an alert.
 * Closed with Esc, double-click or the ✕ button.
 */
export default function FocusView({
  target, proxyBase, onClose,
}: { target: FocusTarget; proxyBase: string; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [ready, setReady] = useState(false);
  const [retry, setRetry] = useState(0);

  // The parent remounts this view (key=cameraId) when the camera changes,
  // so `ready` starts false for each camera.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let player: MpegtsPlayer | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      player = createLivePlayer(proxyWsUrl(proxyBase, target.cameraId, "focus"));
      if (!player) return;
      player.attachMediaElement(video);
      player.load();
      player.play().catch(() => {});
      player.on("error", () => {
        timer = setTimeout(() => setRetry((n) => n + 1), 2000);
      });
    } catch (e) {
      console.error("focus player failed", target.cameraId, e);
    }
    return () => {
      if (timer) clearTimeout(timer);
      try { player?.destroy(); } catch {}
    };
  }, [target.cameraId, proxyBase, retry]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === "Escape") onClose(); }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const alerted = Boolean(target.alertLabel);
  return (
    <div
      className="fixed inset-0 z-30 bg-black"
      style={alerted ? { outline: "6px solid #dc2626", outlineOffset: -6, animation: "wallpulse 1s infinite" } : undefined}
      onDoubleClick={onClose}
    >
      <video
        ref={videoRef}
        style={{ width: "100%", height: "100%", objectFit: "contain", display: "block", background: "#000" }}
        muted
        playsInline
        autoPlay
        onCanPlay={() => setReady(true)}
      />
      {!ready && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none text-neutral-400 text-sm">
          <div className="bg-black/70 px-3 py-1.5 rounded">Conectare HD…</div>
        </div>
      )}
      <div className="absolute left-3 bottom-3 px-2.5 py-1 rounded text-sm bg-black/60 text-white">
        {target.siteLabel} · {target.name}
      </div>
      {alerted && (
        <div className="absolute left-3 top-3 px-3 py-1.5 rounded text-base bg-red-600 text-white font-bold">
          ⚠ {target.alertLabel} · {new Date(target.since).toLocaleTimeString("ro-RO")}
        </div>
      )}
      <button
        onClick={onClose}
        className="absolute top-3 right-3 px-3 py-1.5 text-sm bg-neutral-800/80 text-white rounded hover:bg-neutral-700"
      >
        ✕ Înapoi la perete (Esc)
      </button>
    </div>
  );
}
