// Telegram Bot API (phone notifications). The YOLO worker sends the alerts and
// handles the buttons; the web app only tests the settings.
export const TELEGRAM_API = (process.env.TELEGRAM_API || "https://api.telegram.org").replace(/\/$/, "");

export function parseChats(v: unknown): string[] {
  return String(v ?? "").split(/[\s,;]+/).filter(c => /^-?\d{3,20}$/.test(c));
}

export async function telegram(token: string, method: string, body: Record<string, unknown>) {
  const r = await fetch(`${TELEGRAM_API}/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const out = await r.json().catch(() => ({ ok: false, description: `HTTP ${r.status}` }));
  if (!out.ok) throw new Error(out.description || `HTTP ${r.status}`);
  return out.result;
}
