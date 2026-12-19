// Sectors of the dispatch: gas stations (SRM / SRGN) with gas stations,
// photovoltaic parks with PV parks. Client-safe.
export const SECTORS = [
  { value: "GAZ", label: "Gaze (SRM / SRGN)", short: "Gaze" },
  { value: "FOTOVOLTAIC", label: "Parc fotovoltaic", short: "Fotovoltaic" },
  { value: "ALTUL", label: "Alte obiective", short: "Altele" },
] as const;

export type Sector = (typeof SECTORS)[number]["value"];

export const DEFAULT_SECTOR: Sector = "GAZ";

export function normalizeSector(v: unknown): Sector | null {
  const s = String(v ?? "").trim().toUpperCase();
  return (SECTORS.find((x) => x.value === s)?.value as Sector | undefined) ?? null;
}

export function sectorLabel(v: string | null | undefined, short = false): string {
  const s = SECTORS.find((x) => x.value === v);
  if (!s) return short ? "Toate" : "Toate sectoarele";
  return short ? s.short : s.label;
}

/** Colors for the sector badge (distinct in lightness too; the label is always written). */
export const SECTOR_BADGE: Record<string, string> = {
  GAZ: "bg-sky-900/40 text-sky-300",
  FOTOVOLTAIC: "bg-amber-900/40 text-amber-300",
  ALTUL: "bg-slate-700 text-slate-300",
};
