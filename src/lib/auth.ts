import { AuthOptions } from "next-auth";
import type { JWT } from "next-auth/jwt";
import CredentialsProvider from "next-auth/providers/credentials";
import { compareSync } from "bcryptjs";
import { prisma } from "./prisma";
import { AUTH_SECRET } from "./auth-secret";
import { verifyTotp } from "./totp";
import { auditLogin, clientIp, registerFailure } from "./login-guard";

// Error codes surfaced to the login page (result.error).
export const LOGIN_ERRORS = {
  OTP_REQUIRED: "OTP_REQUIRED",
  OTP_INVALID: "OTP_INVALID",
  LOCKED: "LOCKED",
} as const;

export const authOptions: AuthOptions = {
  providers: [
    CredentialsProvider({
      name: "Credentials",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Parolă", type: "password" },
        otp: { label: "Cod 2FA", type: "text" },
      },
      async authorize(credentials, req) {
        if (!credentials?.email || !credentials?.password) return null;
        const ip = clientIp(req?.headers as Record<string, unknown> | undefined);

        const user = await prisma.user.findUnique({
          where: { email: credentials.email },
          include: { organization: true },
        });

        if (!user || !user.active) return null;
        if (!user.organization.active) return null;

        if (user.lockedUntil && user.lockedUntil > new Date()) {
          await auditLogin(user.organizationId, user.id, "LOGIN_LOCKED", ip, { stillLocked: true });
          throw new Error(LOGIN_ERRORS.LOCKED);
        }

        const isValid = compareSync(credentials.password, user.passwordHash);
        if (!isValid) {
          await registerFailure(user, ip, "password");
          return null;
        }

        if (user.totpEnabled && user.totpSecret) {
          const otp = (credentials as { otp?: string }).otp?.trim();
          if (!otp) throw new Error(LOGIN_ERRORS.OTP_REQUIRED);
          if (!verifyTotp(user.totpSecret, otp)) {
            await registerFailure(user, ip, "otp");
            throw new Error(LOGIN_ERRORS.OTP_INVALID);
          }
        }

        await prisma.user.update({
          where: { id: user.id },
          data: { failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() },
        });
        await auditLogin(user.organizationId, user.id, "LOGIN", ip, { twoFactor: user.totpEnabled });

        const sessionHours = user.organization.sessionHours || 12;
        return {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
          organizationId: user.organizationId,
          organizationName: user.organization.name,
          organizationSlug: user.organization.slug,
          organizationPlan: user.organization.plan,
          must2fa: user.organization.require2fa && !user.totpEnabled,
          expiresAt: Date.now() + sessionHours * 3600_000,
        };
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user, trigger }) {
      if (user) {
        const u = user as {
          id: string;
          role: string;
          organizationId: string;
          organizationName: string;
          organizationSlug: string;
          organizationPlan: string;
          must2fa: boolean;
          expiresAt: number;
        };
        token.id = u.id;
        token.role = u.role;
        token.organizationId = u.organizationId;
        token.organizationName = u.organizationName;
        token.organizationSlug = u.organizationSlug;
        token.organizationPlan = u.organizationPlan;
        token.must2fa = u.must2fa;
        token.expiresAt = u.expiresAt;
      }
      // Session length is set per organization (Setări > Securitate).
      if (typeof token.expiresAt === "number" && Date.now() > token.expiresAt) {
        return {} as JWT;
      }
      // After enabling 2FA or a role change the client calls update().
      if (trigger === "update" && token.id) {
        const fresh = await prisma.user.findUnique({
          where: { id: token.id as string },
          include: { organization: { select: { require2fa: true } } },
        });
        if (!fresh || !fresh.active) return {} as JWT;
        token.role = fresh.role;
        token.must2fa = fresh.organization.require2fa && !fresh.totpEnabled;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = token.id as string;
        session.user.role = token.role as string;
        session.user.organizationId = token.organizationId as string;
        session.user.organizationName = token.organizationName as string;
        session.user.organizationSlug = token.organizationSlug as string;
        session.user.organizationPlan = token.organizationPlan as string;
        session.user.must2fa = Boolean(token.must2fa);
      }
      return session;
    },
  },
  pages: {
    signIn: "/login",
  },
  session: {
    strategy: "jwt",
  },
  secret: AUTH_SECRET,
};
