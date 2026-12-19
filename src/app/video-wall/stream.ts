// Shared helpers for the video wall: where the stream proxy is and how to
// start an mpegts.js player on a <video> element.

export type MpegtsPlayer = {
  attachMediaElement(el: HTMLVideoElement): void;
  load(): void;
  play(): Promise<void>;
  destroy(): void;
  on(ev: string, cb: (...args: unknown[]) => void): void;
};

declare global {
  interface Window {
    mpegts?: {
      isSupported(): boolean;
      createPlayer(media: { type: string; isLive: boolean; url: string }, config?: Record<string, unknown>): MpegtsPlayer;
    };
  }
}

// wall = small tile (camera substream), focus = one camera in HD.
export type StreamMode = "wall" | "focus";

const PROXY_STORAGE_KEY = "dispecerat.streamProxy";

/**
 * Base URL of the stream proxy, in order of priority:
 *   1. ?proxy=http://127.0.0.1:4011 in the page URL (the desktop app adds it
 *      when it runs a proxy on this PC; remembered for later pages),
 *   2. the value remembered from (1),
 *   3. NEXT_PUBLIC_STREAM_PROXY,
 *   4. port 4011 on the web server.
 */
export function resolveProxyBase(configured: string): string {
  if (typeof window === "undefined") return configured;
  const fromQuery = new URLSearchParams(window.location.search).get("proxy");
  try {
    if (fromQuery) window.localStorage.setItem(PROXY_STORAGE_KEY, fromQuery);
    const remembered = window.localStorage.getItem(PROXY_STORAGE_KEY);
    if (remembered) return remembered;
  } catch {}
  return configured;
}

export function proxyWsUrl(proxyBase: string, cameraId: string, mode: StreamMode): string {
  let host: string;
  if (proxyBase) {
    try { host = new URL(proxyBase).host; }
    catch { host = `${window.location.hostname}:4011`; }
  } else {
    host = `${window.location.hostname}:4011`;
  }
  // A proxy on this PC is plain ws even when the console is served over https
  // (browsers allow ws://127.0.0.1 from secure pages).
  const local = /^(127\.0\.0\.1|localhost)(:|$)/.test(host);
  const wsScheme = window.location.protocol === "https:" && !local ? "wss" : "ws";
  return `${wsScheme}://${host}/ws/${encodeURIComponent(cameraId)}?mode=${mode}`;
}

export function createLivePlayer(url: string): MpegtsPlayer | null {
  if (!window.mpegts?.isSupported()) return null;
  return window.mpegts.createPlayer(
    { type: "mpegts", isLive: true, url },
    {
      enableWorker: true,
      enableStashBuffer: false,
      stashInitialSize: 64,
      liveBufferLatencyChasing: true,
      liveBufferLatencyMaxLatency: 3.0,
      liveBufferLatencyMinRemain: 0.5,
      autoCleanupSourceBuffer: true,
    }
  );
}
