// Shared by next-auth and src/proxy.ts (which must not import prisma).
export const AUTH_SECRET = process.env.NEXTAUTH_SECRET || "interguard-secret-dev-key-change-in-production";
