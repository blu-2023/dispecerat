import { PrismaClient } from "@/generated/prisma/client";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import path from "path";
import { auditHash, withAuditLock } from "./audit-chain";

const dbPath = path.resolve(process.cwd(), "dev.db");

function makeClient() {
  const base = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: `file:${dbPath}` }),
  });
  // Every auditLog.create gets its timestamp, previous hash and hash here,
  // so callers keep writing audit entries the usual way.
  return base.$extends({
    query: {
      auditLog: {
        async create({ args, query }) {
          return withAuditLock(async () => {
            const data = args.data as Record<string, unknown>;
            const organizationId = String(
              data.organizationId ?? (data.organization as { connect?: { id?: string } })?.connect?.id ?? ""
            );
            const last = await base.auditLog.findFirst({
              where: { organizationId, hash: { not: null } },
              orderBy: [{ createdAt: "desc" }],
              select: { hash: true, createdAt: true },
            });
            let createdAt = new Date();
            if (last && createdAt.getTime() <= last.createdAt.getTime()) {
              createdAt = new Date(last.createdAt.getTime() + 1);
            }
            const userId = (data.userId as string | null | undefined) ??
              (data.user as { connect?: { id?: string } })?.connect?.id ?? null;
            const prevHash = last?.hash ?? null;
            const hash = auditHash(prevHash, {
              organizationId,
              userId,
              action: String(data.action),
              entityType: String(data.entityType),
              entityId: (data.entityId as string | null | undefined) ?? null,
              details: (data.details as string | null | undefined) ?? null,
              ip: (data.ip as string | null | undefined) ?? null,
              createdAt,
            });
            args.data = { ...args.data, createdAt, prevHash, hash } as typeof args.data;
            return query(args);
          });
        },
      },
    },
  });
}

type Client = ReturnType<typeof makeClient>;

const globalForPrisma = globalThis as unknown as {
  prisma: Client | undefined;
};

export const prisma = globalForPrisma.prisma ?? makeClient();

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
