import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: { position: "bottom-left" },
  // NEXT_DIST_DIR lets a second dev server run beside the first (e.g. one pointed at a local fork)
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  // In production Vercel serves api/backtest.py itself. In `next dev`, forward to the local Python server
  // (npm run dev:api) so the same URL works.
  // No other site may frame the app (a framed /sign page under a fake overlay is clickjacking), and the page may not be
  // turned into a form or plugin host. Built during ETHGlobal Agentic Markets.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'; base-uri 'self'; object-src 'none'; form-action 'self'" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
        ],
      },
    ];
  },
  async rewrites() {
    if (process.env.NODE_ENV !== "development") return [];
    return [{ source: "/api/backtest", destination: "http://127.0.0.1:8787/api/backtest" }];
  },
};

export default nextConfig;
