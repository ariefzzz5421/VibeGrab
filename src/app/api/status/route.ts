import { NextResponse } from "next/server";
import { binaryStatus, cookiesConfigured, hasLocalMusicDir } from "@/lib/server/yt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const [binaries, musicDir] = await Promise.all([
    binaryStatus(),
    hasLocalMusicDir(),
  ]);
  // Booleans only — never leak absolute disk paths to the client.
  return NextResponse.json({
    ytDlp: binaries.ytDlp,
    ffmpeg: binaries.ffmpeg,
    hasLocalMusicDir: musicDir,
    cookies: cookiesConfigured(),
  });
}
