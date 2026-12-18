// Tamper-evident audit log: every entry stores sha256(previous hash + its own
// fields). Editing or deleting an entry in the middle breaks the chain, which
// /api/audit/verify reports. Retention only removes the oldest entries, so
// the first remaining entry is simply the new anchor.
import { createHash } from "crypto";

export type AuditFields = {
  organizationId: string;
  userId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  details: string | null;
  ip: string | null;
  createdAt: Date;
};

export function auditHash(prevHash: string | null, f: AuditFields): string {
  const payload = JSON.stringify([
    prevHash ?? "",
    f.organizationId,
    f.userId ?? "",
    f.action,
    f.entityType,
    f.entityId ?? "",
    f.details ?? "",
    f.ip ?? "",
    f.createdAt.toISOString(),
  ]);
  return createHash("sha256").update(payload).digest("hex");
}

export type ChainResult = {
  ok: boolean;
  checked: number;
  legacy: number; // entries written before the chain existed (no hash)
  firstBad?: { id: string; createdAt: string; action: string; reason: string };
};

export function verifyChain(rows: (AuditFields & { id: string; prevHash: string | null; hash: string | null })[]): ChainResult {
  let prev: string | null = null;
  let started = false;
  let checked = 0;
  let legacy = 0;
  for (const r of rows) {
    if (!r.hash) {
      if (started) {
        return { ok: false, checked, legacy, firstBad: bad(r, "intrare fără amprentă după pornirea lanțului") };
      }
      legacy++;
      continue;
    }
    if (started && r.prevHash !== prev) {
      return { ok: false, checked, legacy, firstBad: bad(r, "legătura cu intrarea anterioară lipsește (ștearsă?)") };
    }
    if (auditHash(r.prevHash, r) !== r.hash) {
      return { ok: false, checked, legacy, firstBad: bad(r, "conținut modificat") };
    }
    started = true;
    prev = r.hash;
    checked++;
  }
  return { ok: true, checked, legacy };
}

function bad(r: { id: string; createdAt: Date; action: string }, reason: string) {
  return { id: r.id, createdAt: r.createdAt.toISOString(), action: r.action, reason };
}

// Serialise writes per process so two concurrent entries never share a prevHash.
let tail: Promise<unknown> = Promise.resolve();
export function withAuditLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = tail.then(fn, fn);
  tail = run.catch(() => undefined);
  return run;
}
