import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { claimPendingFile } from "@/lib/server/yt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CONTENT_TYPES: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".opus": "audio/opus",
  ".ogg": "audio/ogg",
};

/**
 * One-time pickup for a finished download. The temp file (and its temp
 * directory) is deleted as soon as the response stream ends.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const pending = claimPendingFile(token);
  if (!pending) {
    return Response.json(
      { error: "This download link has expired or was already used." },
      { status: 404 },
    );
  }

  let size: number;
  try {
    size = (await fs.stat(/*turbopackIgnore: true*/ pending.filePath)).size;
  } catch {
    return Response.json(
      { error: "The downloaded file is no longer available." },
      { status: 404 },
    );
  }

  const cleanup = () =>
    fs
      .rm(/*turbopackIgnore: true*/ path.dirname(pending.filePath), { recursive: true, force: true })
      .catch(() => undefined);

  const nodeStream = createReadStream(/*turbopackIgnore: true*/ pending.filePath);
  nodeStream.on("close", () => void cleanup());
  nodeStream.on("error", () => void cleanup());

  const ext = path.extname(pending.filename).toLowerCase();
  const encodedName = encodeURIComponent(pending.filename);

  return new Response(Readable.toWeb(nodeStream) as ReadableStream, {
    headers: {
      "Content-Type": CONTENT_TYPES[ext] ?? "application/octet-stream",
      "Content-Length": String(size),
      "Content-Disposition": `attachment; filename*=UTF-8''${encodedName}`,
      "Cache-Control": "no-store",
    },
  });
}
