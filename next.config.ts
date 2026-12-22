import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Pin the workspace root to this project. Stray package-lock.json files higher
  // up the tree otherwise make Next infer the wrong root (it picked ~/ ), which
  // corrupts the Turbopack RSC client manifest (the global-error.js lookup fails).
  // process.cwd() is the project root in both places we run: dev via
  // `npm --prefix <dir>` and prod via systemd WorkingDirectory.
  turbopack: {
    root: process.cwd(),
  },
};

export default nextConfig;
