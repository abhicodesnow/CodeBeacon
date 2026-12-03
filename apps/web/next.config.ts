import type { NextConfig } from "next";

// Calls from the browser to the FastAPI service go through the server-side
// proxy in src/app/api/backend/[...path]/route.ts (configured with
// BACKEND_URL and CODEBEACON_API_KEY), so no rewrites are needed here.
const nextConfig: NextConfig = {
  allowedDevOrigins: ["localhost", "127.0.0.1", "192.168.1.7"],
};

export default nextConfig;
