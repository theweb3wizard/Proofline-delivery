import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@proofline/core"],
  turbopack: {
    resolveAlias: {
      fs: { browser: "./src/lib/empty-fs.ts" },
    },
  },
};

export default nextConfig;
