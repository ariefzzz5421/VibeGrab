import {
  isDownloadFormat,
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
  let body: { url?: unknown; format?: unknown; saveToMusic?: unknown; subfolder?: unknown };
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
          "Paste a valid https URL from YouTube, SoundCloud, TikTok, or Instagram.",
      },
      { status: 400 },
    );
  }
  if (!isDownloadFormat(body.format)) {
    return Response.json(
      {
        error:
          "Format must be one of: m4a_original, mp3_128, mp3_256, mp3_320, mp4_360, mp4_720, mp4_1080.",
      },
      { status: 400 },
    );
  }

  const format = body.format;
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
          format,
          saveToMusic: body.saveToMusic === true,
          subfolder: typeof body.subfolder === "string" ? body.subfolder : null,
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
