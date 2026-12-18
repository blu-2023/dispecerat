// Licence plates: normalization and white / black list matching.
import { prisma } from "@/lib/prisma";

export const PLATE_LISTS = ["WHITE", "BLACK"] as const;
export type PlateList = (typeof PLATE_LISTS)[number];
export const LIST_LABEL: Record<PlateList, string> = { WHITE: "Listă albă", BLACK: "Listă neagră" };
export const ANPR_MODES = ["off", "ai", "camera"] as const;
export const ANPR_ALERTS = ["black", "notwhite"] as const;

/** "b-123 abc" → "B123ABC" */
export function normalizePlate(p: unknown): string {
  return String(p ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
}

/**
 * One line of a pasted list: "B 123 ABC Ion Popescu", "CJ-01-XYZ; Firma X",
 * "AB123CD<TAB>…". Returns the plate and the rest as label.
 */
export function parsePlateLine(line: string): { plate: string; label: string | null } {
  const t = line.trim();
  let raw: string, rest: string;
  const sep = t.search(/[,;\t]/);
  const ro = t.match(/^([A-Za-z]{1,2})[ -]?(\d{2,3})[ -]?([A-Za-z]{3})(?![A-Za-z0-9])(.*)$/);
  if (sep > 0) { raw = t.slice(0, sep); rest = t.slice(sep + 1); }
  else if (ro) { raw = ro[1] + ro[2] + ro[3]; rest = ro[4]; }
  else { const i = t.search(/\s/); raw = i < 0 ? t : t.slice(0, i); rest = i < 0 ? "" : t.slice(i); }
  return { plate: normalizePlate(raw), label: rest.trim().slice(0, 120) || null };
}

/** Edit distance, capped: returns max+1 as soon as it is exceeded. */
export function editDistance(a: string, b: string, max = 2): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]);
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

export type PlateMatch = { list: PlateList; fuzzy: boolean; plate: string; label: string | null } | null;

type Entry = { plate: string; list: string; label: string | null };

/**
 * Exact match first; otherwise one character off (OCR misreads such as 0/O,
 * 8/B) for plates of 5+ characters. Black wins over white on a tie.
 */
export function matchEntries(plate: string, entries: Entry[]): PlateMatch {
  const exact = entries.filter(e => e.plate === plate);
  const pick = (list: Entry[], fuzzy: boolean): PlateMatch => {
    const e = list.find(x => x.list === "BLACK") ?? list[0];
    return e ? { list: e.list as PlateList, fuzzy, plate: e.plate, label: e.label } : null;
  };
  if (exact.length) return pick(exact, false);
  if (plate.length < 5) return null;
  return pick(entries.filter(e => e.plate.length >= 5 && editDistance(plate, e.plate, 1) <= 1), true);
}

export async function matchPlate(organizationId: string, plate: string): Promise<PlateMatch> {
  const now = new Date();
  const entries = await prisma.plateEntry.findMany({
    where: { organizationId, OR: [{ validUntil: null }, { validUntil: { gt: now } }] },
    select: { plate: true, list: true, label: true },
  });
  return matchEntries(plate, entries);
}

/** Should this read raise an alert, given the camera's rule? */
export function plateAlert(rule: string, m: PlateMatch): { alert: boolean; reason: string | null } {
  if (m?.list === "BLACK") return { alert: true, reason: m.fuzzy ? "posibil pe lista neagră" : "listă neagră" };
  if (rule === "notwhite" && m?.list !== "WHITE") return { alert: true, reason: "nu e pe lista albă" };
  return { alert: false, reason: null };
}
