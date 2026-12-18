// Where the consoles get live alerts: the YOLO worker that currently runs
// detection (with a standby server it can move). Falls back to this host.
let cached: { url: string; at: number } | null = null;

export async function workerWsUrl(): Promise<string> {
  const port = Number(process.env.NEXT_PUBLIC_YOLO_WS_PORT || 4002);
  const fallback = `ws://${window.location.hostname}:${port}`;
  if (cached && Date.now() - cached.at < 15000) return cached.url;
  let url = fallback;
  try {
    const r = await fetch("/api/system/worker", { cache: "no-store" });
    if (r.ok) url = (await r.json()).wsUrl || fallback;
  } catch {}
  cached = { url, at: Date.now() };
  return url;
}
