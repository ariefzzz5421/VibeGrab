import { NextResponse } from "next/server";
import { fetchVideoInfo, parseYouTubeUrl, YtError } from "@/lib/server/yt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = parseYouTubeUrl(
    (body as { url?: unknown } | null)?.url,
  );
  if (!parsed) {
    return NextResponse.json(
      {
        error:
          "Paste a valid https YouTube URL (youtube.com, music.youtube.com, or youtu.be).",
      },
      { status: 400 },
    );
  }

  try {
    const info = await fetchVideoInfo(parsed.canonicalUrl);
    return NextResponse.json(info);
  } catch (err) {
    const status = err instanceof YtError ? err.status : 502;
    const message =
      err instanceof Error ? err.message : "Could not fetch video info.";
    return NextResponse.json({ error: message }, { status });
  }
}
