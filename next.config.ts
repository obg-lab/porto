import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  logging: { incomingRequests: false },
  // The pages opened from an emailed link (`linkPage` in src/accounts/links.ts). Without the header, loading
  // their assets would repeat the token in `Referer`, which ends up in access logs.
  async headers() {
    return ["/invite", "/verify-email", "/reset-password"].map((source) => ({
      source, headers: [{ key: "Referrer-Policy", value: "no-referrer" }],
    }));
  },
};

export default nextConfig;
