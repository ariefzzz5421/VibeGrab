import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Server-only helpers for VibeGrab.
 *
 * Security rules enforced here:
 * - YouTube URLs are validated against a strict host allowlist and then
 *   REBUILT from the extracted video id, so nothing user-supplied ever
 *   reaches a shell or an arbitrary fetch (SSRF / command injection safe).
 * - Binaries are always executed with `spawn(cmd, argsArray)` — never
 *   `exec` with string concatenation.
 * - Filenames are sanitized (Windows-illegal chars, reserved names,
 *   trailing dots/spaces) and destination paths are verified to stay
 *   inside the configured music directory (path traversal safe).
 */

export const AUDIO_FORMATS = [
  "m4a_original",
  "mp3_128",
  "mp3_256",
  "mp3_320",
  // Legacy aliases kept so older clients/history keep working.
  "mp3",
  "m4a",
  "wav",
] as const;
export type AudioFormat = (typeof AUDIO_FORMATS)[number];

export const VIDEO_FORMATS = [
  "mp4_360",
  "mp4_720",
  "mp4_1080",
  "mp4_best",
  "webm",
] as const;
export type VideoFormat = (typeof VIDEO_FORMATS)[number];

export const DOWNLOAD_FORMATS = [...AUDIO_FORMATS, ...VIDEO_FORMATS] as const;
export type DownloadFormat = (typeof DOWNLOAD_FORMATS)[number];

const OUTPUT_EXTENSIONS: Record<DownloadFormat, string> = {
  m4a_original: "m4a",
  mp3_128: "mp3",
  mp3_256: "mp3",
  mp3_320: "mp3",
  mp3: "mp3",
  m4a: "m4a",
  wav: "wav",
  mp4_360: "mp4",
  mp4_720: "mp4",
  mp4_1080: "mp4",
  mp4_best: "mp4",
  webm: "webm",
};

export function outputExtension(format: DownloadFormat): string {
  return OUTPUT_EXTENSIONS[format];
}

const ALLOWED_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
]);

const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{6,20}$/;

export interface ParsedYouTubeUrl {
  id: string;
  /** Canonical URL rebuilt from the id — the only URL ever passed to yt-dlp. */
  canonicalUrl: string;
}

export function parseYouTubeUrl(raw: unknown): ParsedYouTubeUrl | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (!ALLOWED_HOSTS.has(url.hostname.toLowerCase())) return null;

  let id: string | null = null;
  if (url.hostname.toLowerCase() === "youtu.be") {
    id = url.pathname.split("/").filter(Boolean)[0] ?? null;
  } else if (url.pathname === "/watch") {
    id = url.searchParams.get("v");
  } else {
    const match = url.pathname.match(/^\/(?:shorts|live|embed|v)\/([^/]+)/);
    id = match?.[1] ?? null;
  }
  if (!id || !VIDEO_ID_PATTERN.test(id)) return null;

  return {
    id,
    canonicalUrl: `https://www.youtube.com/watch?v=${id}`,
  };
}

export function isAudioFormat(value: unknown): value is AudioFormat {
  return (
    typeof value === "string" &&
    (AUDIO_FORMATS as readonly string[]).includes(value)
  );
}

export function isVideoFormat(value: unknown): value is VideoFormat {
  return (
    typeof value === "string" &&
    (VIDEO_FORMATS as readonly string[]).includes(value)
  );
}

export function isDownloadFormat(value: unknown): value is DownloadFormat {
  return isAudioFormat(value) || isVideoFormat(value);
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export function sanitizeFilename(title: string, fallback: string): string {
  const cleaned = title
    .replace(/[<>:"/\\|?*]/g, " ")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "")
    .slice(0, 180)
    .replace(/[. ]+$/g, "");
  if (!cleaned || WINDOWS_RESERVED.test(cleaned)) return fallback;
  return cleaned;
}

/** Absolute path of the optional local Music folder, or null when unset. */
export function localMusicDir(): string | null {
  const dir = process.env.LOCAL_MUSIC_DIR?.trim();
  if (!dir) return null;
  return path.resolve(dir);
}

export async function hasLocalMusicDir(): Promise<boolean> {
  const dir = localMusicDir();
  if (!dir) return false;
  try {
    const stat = await fs.stat(/*turbopackIgnore: true*/ dir);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

export interface BinaryStatus {
  ytDlp: boolean;
  ffmpeg: boolean;
}

function probeBinary(cmd: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok: boolean) => {
      if (!settled) {
        settled = true;
        resolve(ok);
      }
    };
    try {
      const child = spawn(cmd, args, { stdio: "ignore" });
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        done(false);
      }, 5000);
      child.on("error", () => {
        clearTimeout(timer);
        done(false);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        done(code === 0);
      });
    } catch {
      done(false);
    }
  });
}

export async function binaryStatus(): Promise<BinaryStatus> {
  const [ytDlp, ffmpeg] = await Promise.all([
    probeBinary("yt-dlp", ["--version"]),
    probeBinary("ffmpeg", ["-version"]),
  ]);
  return { ytDlp, ffmpeg };
}

export class YtError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

function friendlyYtDlpError(stderr: string): YtError {
  const text = stderr.toLowerCase();
  if (text.includes("private video")) {
    return new YtError("This video is private and cannot be downloaded.", 422);
  }
  if (
    text.includes("video unavailable") ||
    text.includes("removed") ||
    text.includes("does not exist")
  ) {
    return new YtError("This video is unavailable or has been removed.", 422);
  }
  if (text.includes("sign in to confirm your age") || text.includes("age")) {
    return new YtError(
      "This video is age-restricted; yt-dlp needs your browser cookies to fetch it.",
      422,
    );
  }
  if (text.includes("ffmpeg")) {
    return new YtError(
      "ffmpeg is required for conversion but was not found in PATH.",
      503,
    );
  }
  const firstLine = stderr
    .split("\n")
    .map((line) => line.replace(/^ERROR:\s*/i, "").trim())
    .find((line) => line.length > 0);
  return new YtError(
    firstLine ? `yt-dlp failed: ${firstLine.slice(0, 240)}` : "yt-dlp failed.",
    502,
  );
}

export type PresetFormat =
  | "m4a_original"
  | "mp3_128"
  | "mp3_256"
  | "mp3_320"
  | "mp4_360"
  | "mp4_720"
  | "mp4_1080";

export interface VideoInfo {
  id: string;
  title: string;
  uploader: string;
  duration: number | null;
  thumbnail: string | null;
  /** Estimated bytes per preset; null when yt-dlp gives no usable size/bitrate. */
  estimates: Record<PresetFormat, number | null>;
}

interface RawFormat {
  ext?: unknown;
  height?: unknown;
  vcodec?: unknown;
  acodec?: unknown;
  abr?: unknown;
  tbr?: unknown;
  filesize?: unknown;
  filesize_approx?: unknown;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}

function streamBytes(format: RawFormat, duration: number | null): number | null {
  const size = num(format.filesize) ?? num(format.filesize_approx);
  if (size) return Math.round(size);
  const bitrate = num(format.tbr) ?? num(format.abr);
  if (bitrate && duration) return Math.round((bitrate * 1000 * duration) / 8);
  return null;
}

function estimateSizes(
  rawFormats: unknown,
  duration: number | null,
): Record<PresetFormat, number | null> {
  const formats = Array.isArray(rawFormats)
    ? (rawFormats as RawFormat[])
    : [];
  const mp3 = (kbps: number) =>
    duration ? Math.round(((kbps * 1000) / 8) * duration) : null;

  const audioOnly = formats.filter(
    (f) => f.vcodec === "none" || f.vcodec == null,
  );
  const m4aCandidates = audioOnly
    .filter((f) => f.ext === "m4a")
    .sort((a, b) => (num(b.abr) ?? 0) - (num(a.abr) ?? 0));
  const bestAudio =
    m4aCandidates[0] ??
    [...audioOnly].sort((a, b) => (num(b.abr) ?? 0) - (num(a.abr) ?? 0))[0];
  const audioBytes = bestAudio ? streamBytes(bestAudio, duration) : null;

  const videoEstimate = (maxHeight: number): number | null => {
    const candidates = formats
      .filter((f) => {
        const height = num(f.height);
        return (
          height !== null &&
          height <= maxHeight &&
          f.vcodec !== "none" &&
          f.vcodec != null
        );
      })
      .sort((a, b) => {
        const heightDiff = (num(b.height) ?? 0) - (num(a.height) ?? 0);
        if (heightDiff !== 0) return heightDiff;
        const aMp4 = a.ext === "mp4" ? 1 : 0;
        const bMp4 = b.ext === "mp4" ? 1 : 0;
        if (aMp4 !== bMp4) return bMp4 - aMp4;
        return (num(b.tbr) ?? 0) - (num(a.tbr) ?? 0);
      });
    const best = candidates[0];
    if (!best) return null;
    const videoBytes = streamBytes(best, duration);
    if (!videoBytes) return null;
    const hasAudio = best.acodec !== "none" && best.acodec != null;
    return hasAudio ? videoBytes : videoBytes + (audioBytes ?? 0);
  };

  return {
    m4a_original: audioBytes,
    mp3_128: mp3(128),
    mp3_256: mp3(256),
    mp3_320: mp3(320),
    mp4_360: videoEstimate(360),
    mp4_720: videoEstimate(720),
    mp4_1080: videoEstimate(1080),
  };
}

export function fetchVideoInfo(canonicalUrl: string): Promise<VideoInfo> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "yt-dlp",
      ["--dump-json", "--no-playlist", "--no-warnings", canonicalUrl],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new YtError("Fetching video info timed out.", 504));
    }, 60_000);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      if (stdout.length > 4_000_000) child.kill("SIGKILL");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (err.code === "ENOENT") {
        reject(
          new YtError(
            "yt-dlp is not installed or not in PATH. Install it, then restart VibeGrab.",
            503,
          ),
        );
      } else {
        reject(new YtError(`Could not start yt-dlp: ${err.message}`, 503));
      }
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(friendlyYtDlpError(stderr));
        return;
      }
      try {
        const json = JSON.parse(stdout) as Record<string, unknown>;
        const duration =
          typeof json.duration === "number" ? json.duration : null;
        resolve({
          id: String(json.id ?? ""),
          title: String(json.title ?? "Untitled"),
          uploader: String(json.uploader ?? json.channel ?? "Unknown channel"),
          duration,
          thumbnail:
            typeof json.thumbnail === "string" ? json.thumbnail : null,
          estimates: estimateSizes(json.formats, duration),
        });
      } catch {
        reject(new YtError("Could not parse video metadata from yt-dlp."));
      }
    });
  });
}

export type DownloadEvent =
  | { type: "stage"; stage: "fetching"; percent: number }
  | { type: "stage"; stage: "converting" }
  | {
      type: "done";
      filename: string;
      sizeBytes: number;
      saved: boolean;
      downloadUrl: string | null;
    }
  | { type: "error"; message: string };

interface PendingFile {
  filePath: string;
  filename: string;
  expiresAt: number;
}

/**
 * One-time download tokens. Files wait in a temp dir until the browser
 * picks them up via GET /api/file/[token]; unclaimed files are deleted
 * after 10 minutes. In-memory only — VibeGrab is a single local process.
 */
const pendingFiles = new Map<string, PendingFile>();

function sweepPendingFiles() {
  const now = Date.now();
  for (const [token, pending] of pendingFiles) {
    if (pending.expiresAt < now) {
      pendingFiles.delete(token);
      void fs.rm(/*turbopackIgnore: true*/ path.dirname(pending.filePath), {
        recursive: true,
        force: true,
      });
    }
  }
}

export function claimPendingFile(token: string): PendingFile | null {
  sweepPendingFiles();
  const pending = pendingFiles.get(token);
  if (!pending) return null;
  pendingFiles.delete(token);
  return pending;
}

function ytDlpDownloadArgs(
  canonicalUrl: string,
  format: DownloadFormat,
  outputTemplate: string,
): string[] {
  const base = [
    "--no-playlist",
    "--no-warnings",
    "--newline",
    "--progress",
    "-o",
    outputTemplate,
  ];
  if (
    format === "mp3" ||
    format === "mp3_128" ||
    format === "mp3_256" ||
    format === "mp3_320"
  ) {
    const quality =
      format === "mp3_128"
        ? "128K"
        : format === "mp3_256"
          ? "256K"
          : "320K";
    return [
      ...base,
      "-x",
      "--audio-format",
      "mp3",
      "--audio-quality",
      quality,
      canonicalUrl,
    ];
  }
  if (format === "wav") {
    return [...base, "-x", "--audio-format", "wav", canonicalUrl];
  }
  if (
    format === "mp4_360" ||
    format === "mp4_720" ||
    format === "mp4_1080"
  ) {
    const maxHeight =
      format === "mp4_360" ? 360 : format === "mp4_720" ? 720 : 1080;
    return [
      ...base,
      "-f",
      `bv*[height<=${maxHeight}][ext=mp4]+ba[ext=m4a]/bv*[height<=${maxHeight}]+ba/b[height<=${maxHeight}][ext=mp4]/b[height<=${maxHeight}]`,
      "--merge-output-format",
      "mp4",
      canonicalUrl,
    ];
  }
  if (format === "mp4_best") {
    return [
      ...base,
      "-f",
      "bv*[ext=mp4]+ba[ext=m4a]/bv*+ba/b",
      "--merge-output-format",
      "mp4",
      canonicalUrl,
    ];
  }
  if (format === "webm") {
    return [
      ...base,
      "-f",
      "bv*[ext=webm]+ba[ext=webm]/bv*+ba/b",
      "--merge-output-format",
      "webm",
      canonicalUrl,
    ];
  }
  // m4a: prefer the original AAC stream; fall back to extraction.
  return [
    ...base,
    "-f",
    "bestaudio[ext=m4a]/bestaudio",
    "-x",
    "--audio-format",
    "m4a",
    canonicalUrl,
  ];
}

async function uniqueDestination(
  dir: string,
  filename: string,
): Promise<string> {
  const ext = path.extname(filename);
  const stem = filename.slice(0, filename.length - ext.length);
  let candidate = path.join(dir, filename);
  for (let i = 1; i < 100; i += 1) {
    try {
      await fs.access(/*turbopackIgnore: true*/ candidate);
      candidate = path.join(dir, `${stem} (${i})${ext}`);
    } catch {
      return candidate;
    }
  }
  return path.join(dir, `${stem} (${Date.now()})${ext}`);
}

export async function runDownload(options: {
  canonicalUrl: string;
  videoId: string;
  format: DownloadFormat;
  saveToMusic: boolean;
  emit: (event: DownloadEvent) => void;
}): Promise<void> {
  const { canonicalUrl, videoId, format, saveToMusic, emit } = options;
  // The Music folder destination is audio-only; video always goes to the
  // browser download, even if a stale client sends saveToMusic=true.
  const wantsMusic = saveToMusic && isAudioFormat(format);
  const musicDir = wantsMusic ? localMusicDir() : null;
  if (wantsMusic && !(await hasLocalMusicDir())) {
    emit({
      type: "error",
      message:
        "LOCAL_MUSIC_DIR is not set or does not exist. Set it in .env.local and restart VibeGrab.",
    });
    return;
  }

  const info = await fetchVideoInfo(canonicalUrl).catch((err: unknown) => {
    emit({
      type: "error",
      message: err instanceof Error ? err.message : "Could not fetch video info.",
    });
    return null;
  });
  if (!info) return;

  const tempDir = await fs.mkdtemp(/*turbopackIgnore: true*/ path.join(os.tmpdir(), "vibegrab-"));
  const outputTemplate = path.join(tempDir, `${videoId}.%(ext)s`);
  const extension = outputExtension(format);
  const filename = `${sanitizeFilename(info.title, videoId)}.${extension}`;

  const cleanup = () =>
    fs.rm(/*turbopackIgnore: true*/ tempDir, { recursive: true, force: true }).catch(() => undefined);

  await new Promise<void>((resolve) => {
    const child = spawn(
      "yt-dlp",
      ytDlpDownloadArgs(canonicalUrl, format, outputTemplate),
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let stderr = "";
    let lastPercent = -1;
    let convertingSent = false;

    const timer = setTimeout(
      () => {
        child.kill("SIGKILL");
        emit({ type: "error", message: "Download timed out after 15 minutes." });
        void cleanup();
        resolve();
      },
      15 * 60_000,
    );

    const onLine = (line: string) => {
      const progress = line.match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
      if (progress) {
        const percent = Math.min(100, Math.max(0, Number(progress[1])));
        if (percent !== lastPercent) {
          lastPercent = percent;
          emit({ type: "stage", stage: "fetching", percent });
        }
        return;
      }
      if (
        !convertingSent &&
        (line.includes("[ExtractAudio]") ||
          line.includes("[Merger]") ||
          line.includes("[VideoConvertor]") ||
          line.includes("[ffmpeg]"))
      ) {
        convertingSent = true;
        emit({ type: "stage", stage: "converting" });
      }
    };

    let buffer = "";
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      lines.forEach(onLine);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      emit({
        type: "error",
        message:
          err.code === "ENOENT"
            ? "yt-dlp is not installed or not in PATH. Install it, then restart VibeGrab."
            : `Could not start yt-dlp: ${err.message}`,
      });
      void cleanup();
      resolve();
    });
    child.on("close", async (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        emit({ type: "error", message: friendlyYtDlpError(stderr).message });
        await cleanup();
        resolve();
        return;
      }
      try {
        const produced = (await fs.readdir(/*turbopackIgnore: true*/ tempDir)).filter((name) =>
          name.startsWith(`${videoId}.`),
        );
        const producedFile =
          produced.find((name) => name.endsWith(`.${extension}`)) ?? produced[0];
        if (!producedFile) {
          throw new YtError("yt-dlp finished but produced no media file.");
        }
        const filePath = path.join(tempDir, producedFile);
        const { size } = await fs.stat(/*turbopackIgnore: true*/ filePath);
        const finalName = producedFile.endsWith(`.${extension}`)
          ? filename
          : `${sanitizeFilename(info.title, videoId)}${path.extname(producedFile)}`;

        if (musicDir) {
          const destination = await uniqueDestination(musicDir, finalName);
          const resolvedMusic = path.resolve(musicDir);
          if (!destination.startsWith(resolvedMusic + path.sep)) {
            throw new YtError("Refusing to write outside the Music folder.", 400);
          }
          await fs.copyFile(/*turbopackIgnore: true*/ filePath, destination);
          await cleanup();
          emit({
            type: "done",
            filename: path.basename(destination),
            sizeBytes: size,
            saved: true,
            downloadUrl: null,
          });
        } else {
          sweepPendingFiles();
          const token = randomUUID();
          pendingFiles.set(token, {
            filePath,
            filename: finalName,
            expiresAt: Date.now() + 10 * 60_000,
          });
          emit({
            type: "done",
            filename: finalName,
            sizeBytes: size,
            saved: false,
            downloadUrl: `/api/file/${token}`,
          });
        }
      } catch (err) {
        emit({
          type: "error",
          message: err instanceof Error ? err.message : "Download failed.",
        });
        await cleanup();
      }
      resolve();
    });
  });
}
