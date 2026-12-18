// Data retention (GDPR art. 5(1)(e) "storage limitation"): personal data from
// cameras is kept only as long as the organization configured in
// Setări → Securitate, then deleted together with its files.
import fs from "fs/promises";
import path from "path";
import { prisma } from "./prisma";
import { CLIPS_DIR, SNAPSHOTS_DIR, baseName } from "./media";

export const RETENTION_LIMITS = {
  retentionDays: { min: 7, max: 3650 },
  plateRetentionDays: { min: 1, max: 3650 },
  accessRetentionDays: { min: 7, max: 3650 },
  // NIS2 incident handling needs a log trail: keep at least 6 months.
  auditRetentionDays: { min: 180, max: 3650 },
  sessionHours: { min: 1, max: 72 },
} as const;

export type RetentionCounts = {
  detections: number;
  plateReads: number;
  accessEvents: number;
  dispatches: number;
  healthEvents: number;
  auditLogs: number;
  files: number;
};

const DAY = 86_400_000;

async function removeFile(dir: string, stored: string | null | undefined): Promise<number> {
  const name = baseName(stored);
  if (!name || !/^[A-Za-z0-9._-]+$/.test(name)) return 0;
  try {
    await fs.unlink(path.join(dir, name));
    return 1;
  } catch {
    return 0;
  }
}

export async function runRetention(organizationId: string, now = new Date()): Promise<RetentionCounts> {
  const org = await prisma.organization.findUnique({ where: { id: organizationId } });
  if (!org) throw new Error("organization not found");
  const before = (days: number) => new Date(now.getTime() - days * DAY);
  const counts: RetentionCounts = {
    detections: 0, plateReads: 0, accessEvents: 0, dispatches: 0, healthEvents: 0, auditLogs: 0, files: 0,
  };

  const oldDetections = await prisma.cameraDetection.findMany({
    where: { createdAt: { lt: before(org.retentionDays) }, camera: { organizationId } },
    select: { id: true, snapshotPath: true, clipPath: true },
  });
  for (const d of oldDetections) {
    counts.files += await removeFile(SNAPSHOTS_DIR, d.snapshotPath);
    counts.files += await removeFile(CLIPS_DIR, d.clipPath);
  }
  if (oldDetections.length) {
    counts.detections = (await prisma.cameraDetection.deleteMany({
      where: { id: { in: oldDetections.map((d) => d.id) } },
    })).count;
  }

  const oldPlates = await prisma.plateRead.findMany({
    where: { createdAt: { lt: before(org.plateRetentionDays) }, camera: { organizationId } },
    select: { id: true, snapshotPath: true },
  });
  for (const p of oldPlates) counts.files += await removeFile(SNAPSHOTS_DIR, p.snapshotPath);
  if (oldPlates.length) {
    counts.plateReads = (await prisma.plateRead.deleteMany({
      where: { id: { in: oldPlates.map((p) => p.id) } },
    })).count;
  }

  counts.accessEvents = (await prisma.accessEvent.deleteMany({
    where: { organizationId, createdAt: { lt: before(org.accessRetentionDays) } },
  })).count;

  // Dispatches still running are kept whatever their age.
  counts.dispatches = (await prisma.dispatch.deleteMany({
    where: {
      organizationId,
      createdAt: { lt: before(org.retentionDays) },
      OR: [{ closedAt: { not: null } }, { cancelled: true }],
    },
  })).count;

  counts.healthEvents = (await prisma.cameraHealthEvent.deleteMany({
    where: { createdAt: { lt: before(org.auditRetentionDays) }, camera: { organizationId } },
  })).count;

  counts.auditLogs = (await prisma.auditLog.deleteMany({
    where: { organizationId, createdAt: { lt: before(org.auditRetentionDays) } },
  })).count;

  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  if (total > 0) {
    await prisma.auditLog.create({
      data: {
        organizationId,
        userId: null,
        action: "RETENTION_RUN",
        entityType: "Organization",
        entityId: organizationId,
        details: JSON.stringify(counts),
      },
    });
  }
  return counts;
}

/**
 * Files the database no longer points to (deleted alerts, failed writes) are
 * removed once they are older than the longest retention of any organization.
 */
export async function sweepOldFiles(now = new Date()): Promise<number> {
  const agg = await prisma.organization.aggregate({ _max: { retentionDays: true } });
  const maxDays = agg._max.retentionDays ?? 90;
  const cutoff = now.getTime() - maxDays * DAY;
  let removed = 0;
  for (const dir of [SNAPSHOTS_DIR, CLIPS_DIR]) {
    let names: string[] = [];
    try {
      names = await fs.readdir(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      const full = path.join(dir, name);
      try {
        const st = await fs.stat(full);
        if (st.isFile() && st.mtimeMs < cutoff) {
          await fs.unlink(full);
          removed++;
        }
      } catch {
        /* raced with the worker */
      }
    }
  }
  return removed;
}

export function clampPolicy(key: keyof typeof RETENTION_LIMITS, value: unknown): number | null {
  const n = Number(value);
  if (!Number.isInteger(n)) return null;
  const { min, max } = RETENTION_LIMITS[key];
  return n < min || n > max ? null : n;
}
