// Wall layouts: how many cameras a wall shows and how they are split
// across the monitors of one dispatcher PC.

/** Per-monitor grids for the standard layouts on a PC with 2 monitors. */
export const WALL_PRESETS = [
  { total: 16, cols: 4, rows: 2 },
  { total: 32, cols: 4, rows: 4 },
  { total: 48, cols: 6, rows: 4 },
  { total: 64, cols: 8, rows: 4 },
] as const;

export const PRESET_MONITORS = 2;

function intParam(v: string | undefined, fallback: number, min: number, max: number) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

/**
 * ?part=i&parts=n → monitor i of n shows the i-th block of cols×rows
 * cameras (monitor 0: cameras 1..32, monitor 1: 33..64 for a 64 layout).
 * Without parts, the window shows the first cols×rows cameras.
 */
export function sliceForPart<T>(
  cameras: T[], slots: number, sp: { part?: string; parts?: string },
): T[] {
  const parts = intParam(sp.parts, 1, 1, 16);
  const part = intParam(sp.part, 0, 0, parts - 1);
  return cameras.slice(part * slots, (part + 1) * slots);
}
