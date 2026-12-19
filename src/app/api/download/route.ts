import {
  isAudioFormat,
  parseYouTubeUrl,
  runDownload,
  type DownloadEvent,
} from "@/lib/server/yt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Streams NDJSON progress events (one JSON object per line):
 *   {"type":"stage","stage":"fetching","percent":42.0}
 *   {"type":"stage","stage":"converting"}
 *   {"type":"done","filename":"...","sizeBytes":123,"saved":false,"downloadUrl":"/api/file/<token>"}
 *   {"type":"error","message":"..."}
 */
export async function POST(request: Request) {
  let body: { url?: unknown; format?: unknown; saveToMusic?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = parseYouTubeUrl(body.url);
  if (!parsed) {
    return Response.json(
      {
        error:
          "Paste a valid https YouTube URL (youtube.com, music.youtube.com, or youtu.be).",
      },
      { status: 400 },
    );
  }
  if (!isAudioFormat(body.format)) {
    return Response.json(
      { error: "Format must be one of: mp3, m4a, wav." },
      { status: 400 },
    );
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: DownloadEvent) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          // Client disconnected; runDownload still cleans up its temp dir.
        }
      };
      try {
        await runDownload({
          canonicalUrl: parsed.canonicalUrl,
          videoId: parsed.id,
          format: body.format as "mp3" | "m4a" | "wav",
          saveToMusic: body.saveToMusic === true,
          emit,
        });
      } catch (err) {
        emit({
          type: "error",
          message: err instanceof Error ? err.message : "Download failed.",
        });
      } finally {
        try {
          controller.close();
        } catch {
          // Already closed by a disconnect.
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    },
  });
}
