import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // VibeGrab is a local-only tool: it shells out to yt-dlp/ffmpeg on the
  // machine running `next start`. It is not designed for serverless hosting.
  poweredByHeader: false,
};

export default nextConfig;
