import { promises as fs } from "node:fs";
import path from "node:path";
import { claimPendingFiles, sanitizeFilename } from "@/lib/server/yt";
import { buildZip } from "@/lib/server/zip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Bundle finished batch downloads (one-time tokens from /api/download)
 * into a single .zip so the browser only sees one download.
 */
export async function POST(request: Request) {
  let body: { tokens?: unknown; filename?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const tokens = Array.isArray(body.tokens)
    ? body.tokens.filter((t): t is string => typeof t === "string")
    : [];
  if (tokens.length === 0 || tokens.length > 50) {
    return Response.json(
      { error: "Provide between 1 and 50 download tokens." },
      { status: 400 },
    );
  }
  const claimed = claimPendingFiles([...new Set(tokens)]);
  if (!claimed) {
    return Response.json(
      { error: "Some files expired. Re-run the batch download." },
      { status: 410 },
    );
  }
  try {
    const entries = await Promise.all(
      claimed.map(async (file) => ({
        filename: file.filename,
        data: await fs.readFile(/*turbopackIgnore: true*/ file.filePath),
      })),
    );
    const zip = buildZip(entries);
    const name = `${sanitizeFilename(
      typeof body.filename === "string" ? body.filename : "VibeGrab",
      "VibeGrab",
    )}.zip`;
    return new Response(new Uint8Array(zip), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Length": String(zip.length),
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
        "Cache-Control": "no-store",
      },
    });
  } finally {
    await Promise.all(
      claimed.map((file) =>
        fs
          .rm(/*turbopackIgnore: true*/ path.dirname(file.filePath), {
            recursive: true,
            force: true,
          })
          .catch(() => undefined),
      ),
    );
  }
}
