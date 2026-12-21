import { NextResponse } from "next/server";
import { fetchPlaylistItems, parsePlaylistUrl, YtError } from "@/lib/server/yt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  let body: { url?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const parsed = parsePlaylistUrl(body.url);
  if (!parsed) {
    return NextResponse.json(
      { error: "Paste a valid https YouTube playlist URL (with a list= parameter)." },
      { status: 400 },
    );
  }
  try {
    const items = await fetchPlaylistItems(parsed.canonicalUrl);
    return NextResponse.json({ items });
  } catch (err) {
    const status = err instanceof YtError ? err.status : 502;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not load playlist." },
      { status },
    );
  }
}
