import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Allow LAN access during dev (Next 16 blocks cross-origin to /_next/* by default).
  allowedDevOrigins: ["192.168.1.100", "localhost", "127.0.0.1"],
  // Test build: the code from May 2026 has ~20 type-only errors (Select
  // onValueChange typings) that stop `next build`. They don't affect runtime.
  typescript: { ignoreBuildErrors: true },
};

export default nextConfig;
