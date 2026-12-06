import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  async headers() {
    return [
      // Pictures that ship with the app: keep them for a day, then refresh in the background.
      {
        source: "/brand/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" }],
      },
    ];
  },
};

export default nextConfig;
