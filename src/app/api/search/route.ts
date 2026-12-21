import { NextResponse } from "next/server";
import { searchYouTube, YtError } from "@/lib/server/yt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  let body: { query?: unknown; type?: unknown; platform?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const query = typeof body.query === "string" ? body.query.trim() : "";
  if (!query || query.length > 200) {
    return NextResponse.json(
      { error: "Type a search keyword (max 200 characters)." },
      { status: 400 },
    );
  }
  if (body.type !== "tracks" && body.type !== "playlists") {
    return NextResponse.json(
      { error: 'Type must be "tracks" or "playlists".' },
      { status: 400 },
    );
  }
  try {
    const items = await searchYouTube(query, body.type, body.platform === "soundcloud" ? "soundcloud" : "youtube");
    return NextResponse.json({ items });
  } catch (err) {
    const status = err instanceof YtError ? err.status : 502;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Search failed." },
      { status },
    );
  }
}
