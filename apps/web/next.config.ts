import type { NextConfig } from "next";

const api = process.env.API_ORIGIN ?? "http://127.0.0.1:8787";

// Set with the same value on the API, so it can trust the visitor address the host reports. Server-side only.
const site = process.env.SITE_PROXY_SECRET ? `/_site/${process.env.SITE_PROXY_SECRET}` : "";

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ["@cuewright/shared"],
  // The API is served same-origin under /v1 so the session cookie stays first-party.
  async rewrites() {
    return [{ source: "/v1/:path*", destination: `${api}${site}/v1/:path*` }];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default config;
