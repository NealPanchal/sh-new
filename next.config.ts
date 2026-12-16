import type { NextConfig } from "next";
import fs from "fs";
import path from "path";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

initOpenNextCloudflareForDev();

function resolveBuildId(): string {
  const versionFile = path.join(process.cwd(), "public", "version.json");
  const isBuildPhase =
    process.env.NEXT_PHASE === "phase-production-build" ||
    process.argv.some((a) => a === "build");

  if (isBuildPhase) {
    const id =
      process.env.VERCEL_GIT_COMMIT_SHA ||
      process.env.VERCEL_DEPLOYMENT_ID ||
      `sh_${Date.now()}`;
    try {
      fs.mkdirSync(path.dirname(versionFile), { recursive: true });
      fs.writeFileSync(
        versionFile,
        JSON.stringify({ buildId: id, builtAt: new Date().toISOString() }),
        "utf8"
      );
    } catch {}
    return id;
  }

  try {
    if (fs.existsSync(versionFile)) {
      const parsed = JSON.parse(fs.readFileSync(versionFile, "utf8"));
      if (parsed?.buildId) return String(parsed.buildId);
    }
  } catch {}
  return process.env.VERCEL_GIT_COMMIT_SHA || "dev";
}

const BUILD_ID = resolveBuildId();

const securityHeaders = [
  {
    key: "X-DNS-Prefetch-Control",
    value: "on",
  },
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
  {
    key: "X-Frame-Options",
    value: "DENY",
  },
  {
    key: "X-Content-Type-Options",
    value: "nosniff",
  },
  {
    key: "Referrer-Policy",
    value: "strict-origin-when-cross-origin",
  },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
];

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_BUILD_ID: BUILD_ID,
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      {
        source: '/version.json',
        headers: [
          { key: 'Cache-Control', value: 'no-store, no-cache, must-revalidate, max-age=0' },
          { key: 'Pragma', value: 'no-cache' },
          { key: 'Expires', value: '0' },
        ],
      },
      {
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-store, no-cache, must-revalidate, max-age=0' },
          { key: 'Pragma', value: 'no-cache' },
          { key: 'Expires', value: '0' },
        ],
      },
      {
        source: '/:path*',
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
