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

/** Supported platforms (host allowlist). Everything else is rejected. */
export const PLATFORM_HOSTS: Record<string, string[]> = {
  youtube: ["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"],
  tiktok: ["tiktok.com", "www.tiktok.com", "vm.tiktok.com", "vt.tiktok.com"],
  instagram: ["instagram.com", "www.instagram.com"],
  facebook: ["facebook.com", "www.facebook.com", "m.facebook.com", "fb.watch"],
};
const ALL_PLATFORM_HOSTS = new Set(Object.values(PLATFORM_HOSTS).flat());

export function platformForHost(hostname: string): string | null {
  const host = hostname.toLowerCase();
  for (const [platform, hosts] of Object.entries(PLATFORM_HOSTS)) {
    if (hosts.includes(host)) return platform;
  }
  return null;
}

const COOKIE_BROWSERS = new Set([
  "chrome", "chromium", "firefox", "edge", "brave", "opera", "vivaldi", "safari",
]);

/**
 * Optional cookies for age/login-gated content, configured server-side only:
 *   YTDLP_COOKIES_FILE=/path/to/cookies.txt
 *   YTDLP_COOKIES_BROWSER=chrome|edge|firefox
 *   (legacy alias: YTDLP_COOKIES_FROM_BROWSER)
 * Never accepted from the client, never returned to it.
 */
export function cookieArgs(): string[] {
  const file = process.env.YTDLP_COOKIES_FILE?.trim();
  if (file) return ["--cookies", file];
  const browser = (
    process.env.YTDLP_COOKIES_BROWSER ?? process.env.YTDLP_COOKIES_FROM_BROWSER
  )?.trim().toLowerCase();
  if (browser && COOKIE_BROWSERS.has(browser)) {
    return ["--cookies-from-browser", browser];
  }
  return [];
}

export function cookiesConfigured(): boolean {
  return cookieArgs().length > 0;
}

export interface ParsedYouTubeUrl {
  id: string;
  platform: string;
  /** Canonical URL rebuilt server-side — the only URL ever passed to yt-dlp. */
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
  if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
  const platform = platformForHost(url.hostname);
  if (!platform) return null;

  if (platform !== "youtube") {
    // Rebuild from host + path only: query/fragment (tracking, tokens)
    // never reach yt-dlp. Path must look like a media page.
    const pathName = url.pathname.replace(/\/+$/, "");
    if (!/^\/[A-Za-z0-9._~%/-]+$/.test(pathName) || pathName.length < 2) return null;
    const segments = pathName.split("/").filter(Boolean);
    if (platform === "instagram" && !["reel", "reels", "p", "tv"].includes(segments[0] ?? "")) {
      return null;
    }
    if (platform === "tiktok" && segments.length < 1) return null;
    if (platform === "facebook") {
      const host = url.hostname.toLowerCase();
      if (host === "fb.watch") {
        if (segments.length !== 1) return null;
        return { id: segments[0], platform, canonicalUrl: `https://fb.watch/${segments[0]}` };
      }
      if (pathName === "/watch") {
        const videoId = url.searchParams.get("v");
        if (!videoId || !/^[0-9]{5,30}$/.test(videoId)) return null;
        return {
          id: videoId,
          platform,
          canonicalUrl: `https://www.facebook.com/watch/?v=${videoId}`,
        };
      }
      if (!["reel", "videos", "share", "story.php", "permalink.php"].includes(segments[0] ?? "")) {
        return null;
      }
      if ((segments[0] === "story.php" || segments[0] === "permalink.php")) {
        const storyId = url.searchParams.get("story_fbid");
        const ownerId = url.searchParams.get("id");
        if (!storyId || !/^[0-9]{5,30}$/.test(storyId)) return null;
        const owner = ownerId && /^[0-9]{5,30}$/.test(ownerId) ? `&id=${ownerId}` : "";
        return {
          id: storyId,
          platform,
          canonicalUrl: `https://www.facebook.com/${segments[0]}?story_fbid=${storyId}${owner}`,
        };
      }
    }
    const host =
      platform === "tiktok"
        ? url.hostname.toLowerCase()
        : platform === "facebook"
          ? "www.facebook.com"
          : "www.instagram.com";
    return {
      id: segments.join("-").slice(0, 80),
      platform,
      canonicalUrl: `https://${host}${pathName}`,
    };
  }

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
    platform: "youtube",
    canonicalUrl: `https://www.youtube.com/watch?v=${id}`,
  };
}

/** Alias: any allowlisted platform URL. */
export const parseMediaUrl = parseYouTubeUrl;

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

/** Strip the YouTube Music auto-channel suffix: "X - Topic" -> "X". */
export function cleanArtist(raw: string): string {
  return raw.replace(/\s*-\s*Topic\s*$/i, "").trim();
}

/**
 * "Artist - Title" filename stem. If the title already starts with the
 * artist name (common on YouTube), the artist is not duplicated.
 */
export function artistTitleStem(artist: string, title: string, fallback: string): string {
  const cleanTitle = title.trim();
  const name = cleanArtist(artist);
  if (!name || /^unknown( channel)?$/i.test(name)) {
    return sanitizeFilename(cleanTitle, fallback);
  }
  const lowerTitle = cleanTitle.toLowerCase();
  const lowerName = name.toLowerCase();
  const alreadyPrefixed =
    lowerTitle === lowerName ||
    lowerTitle.startsWith(`${lowerName} -`) ||
    lowerTitle.startsWith(`${lowerName} –`) ||
    lowerTitle.startsWith(`${lowerName}:`) ||
    lowerTitle.startsWith(`${lowerName} |`);
  return sanitizeFilename(
    alreadyPrefixed ? cleanTitle : `${name} - ${cleanTitle}`,
    fallback,
  );
}

/** Sanitize an optional subfolder inside LOCAL_MUSIC_DIR (no traversal). */
export function sanitizeSubfolder(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const segments = raw
    .split(/[\\/]+/)
    .map((seg) => sanitizeFilename(seg, ""))
    .filter((seg) => seg && seg !== "." && seg !== "..")
    .slice(0, 4);
  return segments.length ? segments.join(path.sep) : null;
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
  if (
    !cookiesConfigured() &&
    (text.includes("login required") ||
      text.includes("log in") ||
      text.includes("login-wall") ||
      text.includes("rate-limit") ||
      text.includes("rate limit") ||
      text.includes("requested content is not available"))
  ) {
    return new YtError(
      "Konten IG/FB ini butuh sesi login — setel YTDLP_COOKIES_BROWSER=edge/chrome di .env.local jika diperlukan.",
      422,
    );
  }
  if (text.includes("sign in to confirm your age") || text.includes("age")) {
    return new YtError(
      "This video is age-restricted; yt-dlp needs your browser cookies to fetch it.",
      422,
    );
  }
  if (text.includes("ffmpeg") && (text.includes("not found") || text.includes("not installed"))) {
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
  /** Uploader with the " - Topic" suffix removed. */
  artist: string;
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
      ["--dump-json", "--no-playlist", "--no-warnings", ...cookieArgs(), canonicalUrl],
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
          artist: cleanArtist(
            String(json.artist ?? json.uploader ?? json.channel ?? "Unknown channel"),
          ),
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

/** Claim several pending files at once (batch ZIP). All-or-nothing. */
export function claimPendingFiles(tokens: string[]): PendingFile[] | null {
  sweepPendingFiles();
  const claimed: PendingFile[] = [];
  for (const token of tokens) {
    const pending = pendingFiles.get(token);
    if (!pending) return null;
    claimed.push(pending);
  }
  for (const token of tokens) pendingFiles.delete(token);
  return claimed;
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
    ...cookieArgs(),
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
      "--embed-metadata",
      "--replace-in-metadata",
      "artist,uploader",
      "\\s*-\\s*Topic$",
      "",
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
    "--embed-metadata",
    "--replace-in-metadata",
    "artist,uploader",
    "\\s*-\\s*Topic$",
    "",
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


const THUMBNAIL_HOST_SUFFIXES = [
  ".ytimg.com",
  ".googleusercontent.com",
  ".sndcdn.com",
  ".cdninstagram.com",
  ".tiktokcdn.com",
  ".tiktokcdn-us.com",
];

/**
 * Embed cover art with ffmpeg directly (yt-dlp's own EmbedThumbnail maps
 * every stream and fails on M4A files carrying a metadata text stream).
 * Best-effort: any failure keeps the original file untouched.
 */
async function embedCoverArt(
  filePath: string,
  thumbnailUrl: string | null,
  tempDir: string,
): Promise<void> {
  if (!thumbnailUrl) return;
  let parsed: URL;
  try {
    parsed = new URL(thumbnailUrl);
  } catch {
    return;
  }
  if (
    parsed.protocol !== "https:" ||
    !THUMBNAIL_HOST_SUFFIXES.some((suffix) => parsed.hostname.endsWith(suffix))
  ) {
    return;
  }
  try {
    const response = await fetch(parsed, {
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length === 0 || bytes.length > 5_000_000) return;
    const coverPath = path.join(tempDir, "cover.jpg");
    await fs.writeFile(/*turbopackIgnore: true*/ coverPath, bytes);
    const ext = path.extname(filePath);
    const outPath = path.join(tempDir, `covered${ext}`);
    const ok = await new Promise<boolean>((resolve) => {
      const child = spawn(
        "ffmpeg",
        [
          "-y", "-v", "error",
          "-i", filePath,
          "-i", coverPath,
          "-map", "0:a",
          "-map", "1:v",
          "-c", "copy",
          "-disposition:v:0", "attached_pic",
          outPath,
        ],
        { stdio: "ignore" },
      );
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve(false);
      }, 60_000);
      child.on("error", () => {
        clearTimeout(timer);
        resolve(false);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve(code === 0);
      });
    });
    if (ok) {
      await fs.rename(/*turbopackIgnore: true*/ outPath, filePath);
    }
  } catch {
    // Cover art is best-effort; the audio file itself is already valid.
  }
}

export async function runDownload(options: {
  canonicalUrl: string;
  videoId: string;
  format: DownloadFormat;
  saveToMusic: boolean;
  subfolder?: string | null;
  emit: (event: DownloadEvent) => void;
}): Promise<void> {
  const { canonicalUrl, videoId, format, saveToMusic, emit } = options;
  const subfolder = sanitizeSubfolder(options.subfolder);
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
  const safeId = videoId.replace(/[^A-Za-z0-9_-]/g, "_");
  const outputTemplate = path.join(tempDir, `${safeId}.%(ext)s`);
  const extension = outputExtension(format);
  const stem = isAudioFormat(format)
    ? artistTitleStem(info.artist, info.title, videoId)
    : sanitizeFilename(info.title, videoId);
  const filename = `${stem}.${extension}`;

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
          name.startsWith(`${safeId}.`),
        );
        const producedFile =
          produced.find((name) => name.endsWith(`.${extension}`)) ?? produced[0];
        if (!producedFile) {
          throw new YtError("yt-dlp finished but produced no media file.");
        }
        const filePath = path.join(tempDir, producedFile);
        if (format === "m4a_original" || format === "m4a" || format.startsWith("mp3")) {
          emit({ type: "stage", stage: "converting" });
          await embedCoverArt(filePath, info.thumbnail, tempDir);
        }
        const { size } = await fs.stat(/*turbopackIgnore: true*/ filePath);
        const finalName = producedFile.endsWith(`.${extension}`)
          ? filename
          : `${stem}${path.extname(producedFile)}`;

        if (musicDir) {
          const targetDir = subfolder ? path.join(musicDir, subfolder) : musicDir;
          const resolvedMusic = path.resolve(musicDir);
          const resolvedTarget = path.resolve(targetDir);
          if (
            resolvedTarget !== resolvedMusic &&
            !resolvedTarget.startsWith(resolvedMusic + path.sep)
          ) {
            throw new YtError("Refusing to write outside the Music folder.", 400);
          }
          await fs.mkdir(/*turbopackIgnore: true*/ resolvedTarget, { recursive: true });
          const destination = await uniqueDestination(resolvedTarget, finalName);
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

export interface SearchItem {
  id: string;
  title: string;
  channel: string;
  artist: string;
  duration: number | null;
  thumbnail: string | null;
  url: string;
  itemCount: number | null;
}

const PLAYLIST_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

/** Validate a playlist URL and rebuild it canonically from the list id. */
export function parsePlaylistUrl(raw: unknown): { id: string; canonicalUrl: string } | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
  const platform = platformForHost(url.hostname);
  if (platform !== "youtube") return null;
  const id = url.searchParams.get("list");
  if (!id || !PLAYLIST_ID_PATTERN.test(id)) return null;
  return { id, canonicalUrl: `https://www.youtube.com/playlist?list=${id}` };
}

function flatEntryToItem(entry: Record<string, unknown>, kind: "tracks" | "playlists"): SearchItem | null {
  const id = typeof entry.id === "string" ? entry.id : "";
  const title = typeof entry.title === "string" ? entry.title.trim() : "";
  if (!id || !title) return null;
  const channel = String(entry.channel ?? entry.uploader ?? "");
  const thumbs = Array.isArray(entry.thumbnails) ? entry.thumbnails : [];
  let thumbnail: string | null = null;
  for (let i = thumbs.length - 1; i >= 0; i -= 1) {
    const t = thumbs[i] as { url?: unknown };
    if (typeof t?.url === "string" && t.url.startsWith("https://")) {
      thumbnail = t.url;
      break;
    }
  }
  if (!thumbnail && kind === "tracks" && VIDEO_ID_PATTERN.test(id)) {
    thumbnail = `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
  }
  const itemCount =
    kind === "playlists"
      ? (num(entry.playlist_count) ?? num(entry.n_entries) ?? num(entry.video_count))
      : null;
  return {
    id,
    title,
    channel,
    artist: cleanArtist(channel),
    duration: typeof entry.duration === "number" ? entry.duration : null,
    thumbnail,
    url: (() => {
      const raw =
        typeof entry.webpage_url === "string"
          ? entry.webpage_url
          : typeof entry.url === "string"
            ? entry.url
            : "";
      try {
        const parsed = new URL(raw);
        if (parsed.protocol === "https:" && ALL_PLATFORM_HOSTS.has(parsed.hostname.toLowerCase())) {
          return raw;
        }
      } catch {
        // fall through to YouTube construction
      }
      return kind === "playlists"
        ? `https://www.youtube.com/playlist?list=${id}`
        : `https://www.youtube.com/watch?v=${id}`;
    })(),
    itemCount: itemCount ? Math.round(itemCount) : null,
  };
}

/**
 * Run yt-dlp --flat-playlist and parse one JSON object per line.
 * The user-controlled target always sits after "--" as a single argv
 * entry, so it can never be interpreted as a flag.
 */
function runFlatPlaylist(target: string, kind: "tracks" | "playlists", cap: number): Promise<SearchItem[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "yt-dlp",
      ["--flat-playlist", "--dump-json", "--no-warnings", ...cookieArgs(), "--", target],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new YtError("Search timed out.", 504));
    }, 90_000);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      if (stdout.length > 16_000_000) child.kill("SIGKILL");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(
        new YtError(
          err.code === "ENOENT"
            ? "yt-dlp is not installed or not in PATH. Install it, then restart VibeGrab."
            : `Could not start yt-dlp: ${err.message}`,
          503,
        ),
      );
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const items: SearchItem[] = [];
      const seen = new Set<string>();
      for (const line of stdout.split("\n")) {
        if (!line.trim()) continue;
        try {
          const entry = JSON.parse(line) as Record<string, unknown>;
          // Playlist containers sometimes appear as a wrapper entry.
          const entries = Array.isArray(entry.entries) ? entry.entries : [entry];
          for (const raw of entries) {
            const item = flatEntryToItem(raw as Record<string, unknown>, kind);
            if (item && !seen.has(item.id)) {
              seen.add(item.id);
              items.push(item);
            }
          }
        } catch {
          // Skip malformed lines; partial results still useful.
        }
        if (items.length >= cap) break;
      }
      if (items.length === 0 && code !== 0) {
        reject(friendlyYtDlpError(stderr));
        return;
      }
      resolve(items.slice(0, cap));
    });
  });
}

export function searchYouTube(
  query: string,
  type: "tracks" | "playlists",
): Promise<SearchItem[]> {
  if (type === "tracks") {
    return runFlatPlaylist(`ytsearch20:${query}`, "tracks", 20);
  }
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=EgIQAw%3D%3D`;
  return runFlatPlaylist(url, "playlists", 20);
}

export function fetchPlaylistItems(canonicalPlaylistUrl: string): Promise<SearchItem[]> {
  return runFlatPlaylist(canonicalPlaylistUrl, "tracks", 500);
}
