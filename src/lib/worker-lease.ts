import { prisma } from "@/lib/prisma";

export const LEASE_MS = Number(process.env.WORKER_LEASE_SECONDS || 30) * 1000;

/** The worker currently running detection, if its lease is still valid. */
export async function activeWorker() {
  const l = await prisma.workerLease.findUnique({ where: { role: "detector" } });
  return l && l.expiresAt > new Date() ? l : null;
}
