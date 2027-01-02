import type { NextConfig } from "next";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const rootPkg = require("../../package.json") as { version: string };

const nextConfig: NextConfig = {
  output: "standalone",
  transpilePackages: ["@nocoo/basalt"],
  turbopack: {
    root: path.join(__dirname, "../.."),
  },
  distDir: process.env.NEXT_DIST_DIR || ".next",
  allowedDevOrigins: ["pew.dev.hexly.ai"],
  images: {
    unoptimized: true,
  },
  env: {
    NEXT_PUBLIC_APP_VERSION: rootPkg.version,
  },
  async redirects() {
    return [
      {
        source: "/leaderboard/agents",
        destination: "/leaderboard/harness",
        permanent: true,
      },
      {
        source: "/projects",
        destination: "/dashboard",
        permanent: true,
      },
      {
        source: "/manage-projects",
        destination: "/dashboard",
        permanent: true,
      },
      {
        source: "/leaderboard/achievements",
        destination: "/leaderboard",
        permanent: true,
      },
      {
        source: "/leaderboard/showcases",
        destination: "/leaderboard",
        permanent: true,
      },
      {
        source: "/settings/showcases",
        destination: "/dashboard",
        permanent: true,
      },
      {
        source: "/admin/showcases",
        destination: "/dashboard",
        permanent: true,
      },
      {
        // Model Prices moved out of /admin to a user-facing route.
        source: "/admin/model-prices",
        destination: "/model-prices",
        permanent: true,
      },
    ];
  },
  async headers() {
    return [
      {
        source: "/manifest.webmanifest",
        headers: [
          { key: "Content-Type", value: "application/manifest+json; charset=utf-8" },
          { key: "Cache-Control", value: "public, max-age=3600" },
        ],
      },
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains; preload",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
          { key: "X-DNS-Prefetch-Control", value: "on" },
        ],
      },
    ];
  },
};

export default nextConfig;
