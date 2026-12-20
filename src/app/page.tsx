"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useAnimationControls } from "motion/react";
import {
  Check,
  ClipboardPaste,
  Download,
  FolderDown,
  History,
  Loader2,
  Music2,
  Video,
  Search,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
import { Logo } from "@/components/logo";
import { cn, formatBytes, formatDuration } from "@/lib/utils";

type Mode = "audio" | "video";
type PresetFormat =
  | "m4a_original"
  | "mp3_128"
  | "mp3_256"
  | "mp3_320"
  | "mp4_360"
  | "mp4_720"
  | "mp4_1080";
// Legacy values may still exist in stored history.
type DownloadFormat =
  | PresetFormat
  | "mp3"
  | "m4a"
  | "wav"
  | "mp4_best"
  | "webm";

interface EngineStatus {
  ytDlp: boolean;
  ffmpeg: boolean;
  hasLocalMusicDir: boolean;
}

interface VideoInfo {
  id: string;
  title: string;
  uploader: string;
  duration: number | null;
  thumbnail: string | null;
  estimates: Record<PresetFormat, number | null>;
}

interface HistoryItem {
  id: string;
  title: string;
  type: Mode;
  format: DownloadFormat;
  resolution: string;
  sizeBytes: number;
  destination: "browser" | "music";
  at: number;
}

type Phase =
  | { kind: "idle" }
  | { kind: "fetching-info" }
  | {
      kind: "downloading";
      format: PresetFormat;
      stage: "fetching" | "converting";
      percent: number;
    }
  | { kind: "done"; format: PresetFormat; filename: string; saved: boolean }
  | { kind: "error"; message: string };

interface PresetRow {
  value: PresetFormat;
  badge: string;
  quality: string;
}

const AUDIO_ROWS: PresetRow[] = [
  { value: "m4a_original", badge: "M4A", quality: "Original" },
  { value: "mp3_128", badge: "MP3", quality: "128 kbps" },
  { value: "mp3_256", badge: "MP3", quality: "256 kbps" },
  { value: "mp3_320", badge: "MP3", quality: "320 kbps" },
];

const VIDEO_ROWS: PresetRow[] = [
  { value: "mp4_360", badge: "MP4", quality: "360p" },
  { value: "mp4_720", badge: "MP4", quality: "720p" },
  { value: "mp4_1080", badge: "MP4", quality: "1080p" },
];

const FORMAT_META: Record<
  DownloadFormat,
  { type: Mode; label: string; resolution: string }
> = {
  m4a_original: { type: "audio", label: "M4A Original", resolution: "Original" },
  mp3_128: { type: "audio", label: "MP3 128 kbps", resolution: "128 kbps" },
  mp3_256: { type: "audio", label: "MP3 256 kbps", resolution: "256 kbps" },
  mp3_320: { type: "audio", label: "MP3 320 kbps", resolution: "320 kbps" },
  mp4_360: { type: "video", label: "MP4 360p", resolution: "360p" },
  mp4_720: { type: "video", label: "MP4 720p", resolution: "720p" },
  mp4_1080: { type: "video", label: "MP4 1080p", resolution: "1080p" },
  mp3: { type: "audio", label: "MP3 320kbps", resolution: "320kbps" },
  m4a: { type: "audio", label: "M4A Original", resolution: "Original" },
  wav: { type: "audio", label: "WAV Lossless", resolution: "Lossless" },
  mp4_best: { type: "video", label: "MP4 Best", resolution: "Best" },
  webm: { type: "video", label: "WebM", resolution: "Best" },
};

function isDownloadFormat(value: unknown): value is DownloadFormat {
  return typeof value === "string" && value in FORMAT_META;
}

const HISTORY_KEY = "vibegrab-history-v1";
const SEGMENTS = 24;

function loadHistory(): HistoryItem[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item): HistoryItem[] => {
      if (
        typeof item !== "object" ||
        item === null ||
        typeof (item as HistoryItem).id !== "string" ||
        typeof (item as HistoryItem).title !== "string" ||
        !isDownloadFormat((item as HistoryItem).format)
      ) {
        return [];
      }
      const stored = item as Partial<HistoryItem> &
        Pick<HistoryItem, "id" | "title" | "format">;
      const meta = FORMAT_META[stored.format];
      return [
        {
          id: stored.id,
          title: stored.title,
          // History written before video mode existed has no type/resolution.
          type: stored.type === "video" ? "video" : meta.type,
          format: stored.format,
          resolution:
            typeof stored.resolution === "string" && stored.resolution
              ? stored.resolution
              : meta.resolution,
          sizeBytes:
            typeof stored.sizeBytes === "number" ? stored.sizeBytes : 0,
          destination: stored.destination === "music" ? "music" : "browser",
          at: typeof stored.at === "number" ? stored.at : 0,
        },
      ];
    });
  } catch {
    return [];
  }
}

function StatusPill({ label, ready }: { label: string; ready: boolean | null }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 font-mono text-[11px] text-zinc-400">
      <span
        className={cn(
          "h-1.5 w-1.5 shrink-0 rounded-full",
          ready === null && "bg-zinc-600",
          ready === true && "bg-emerald-400",
          ready === false && "bg-red-400",
        )}
      />
      {label}
      <span
        className={cn(
          ready === true && "text-emerald-400",
          ready === false && "text-red-400",
        )}
      >
        {ready === null ? "…" : ready ? "Ready" : "Missing"}
      </span>
    </span>
  );
}

function SegmentedProgress({
  percent,
  active,
}: {
  percent: number;
  active: boolean;
}) {
  const filled = Math.round((Math.min(100, Math.max(0, percent)) / 100) * SEGMENTS);
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(percent)}
      className="flex w-full min-w-0 gap-1"
    >
      {Array.from({ length: SEGMENTS }, (_, i) => (
        <span
          key={i}
          className={cn(
            "h-2 min-w-0 flex-1 rounded-[2px] transition-colors duration-200",
            i < filled ? "bg-emerald-400" : "bg-zinc-800",
            active && i === filled - 1 && "segment-head shadow-[0_0_8px_rgba(52,211,153,0.8)]",
          )}
        />
      ))}
    </div>
  );
}

export default function Home() {
  const [status, setStatus] = useState<EngineStatus | null>(null);
  const [url, setUrl] = useState("");
  const [saveToMusic, setSaveToMusic] = useState(false);
  const [info, setInfo] = useState<VideoInfo | null>(null);
  const [infoForUrl, setInfoForUrl] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const inputControls = useAnimationControls();
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setHistory(loadHistory());
    fetch("/api/status")
      .then((res) => res.json() as Promise<EngineStatus>)
      .then(setStatus)
      .catch(() =>
        setStatus({ ytDlp: false, ffmpeg: false, hasLocalMusicDir: false }),
      );
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
    } catch {
      // Storage full/blocked: history is a convenience, never fatal.
    }
  }, [history]);

  const engineMissing = status !== null && (!status.ytDlp || !status.ffmpeg);
  const busy = phase.kind === "fetching-info" || phase.kind === "downloading";
  const previewStale = info !== null && infoForUrl !== url.trim();

  const shakeInput = useCallback(() => {
    void inputControls.start({
      x: [-6, 6, -4, 4, 0],
      transition: { duration: 0.3 },
    });
  }, [inputControls]);

  const fail = useCallback(
    (message: string) => {
      setPhase({ kind: "error", message });
      shakeInput();
    },
    [shakeInput],
  );

  async function handlePaste() {
    setNotice(null);
    try {
      const text = await navigator.clipboard.readText();
      if (text.trim()) {
        setUrl(text.trim());
        setPhase({ kind: "idle" });
      } else {
        setNotice("Clipboard is empty — copy a YouTube link first.");
      }
    } catch {
      setNotice("Clipboard access was blocked. Paste the link manually (Ctrl+V).");
    }
  }

  async function handleFetchInfo() {
    if (!url.trim()) {
      fail("Paste a YouTube URL first.");
      return;
    }
    setNotice(null);
    setPhase({ kind: "fetching-info" });
    try {
      const res = await fetch("/api/info", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: url.trim() }),
      });
      const data = (await res.json()) as VideoInfo & { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Could not fetch video info.");
      setInfo(data);
      setInfoForUrl(url.trim());
      setPhase({ kind: "idle" });
    } catch (err) {
      fail(err instanceof Error ? err.message : "Could not fetch video info.");
    }
  }

  async function handleDownload(format: PresetFormat) {
    if (!info || previewStale) return;
    setNotice(null);
    setPhase({ kind: "downloading", format, stage: "fetching", percent: 0 });
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch("/api/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: url.trim(),
          format,
          saveToMusic:
            FORMAT_META[format].type === "audio" &&
            saveToMusic &&
            status?.hasLocalMusicDir === true,
        }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? "Download failed to start.");
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let finished = false;

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const event = JSON.parse(line) as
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

          if (event.type === "stage" && event.stage === "fetching") {
            setPhase({
              kind: "downloading",
              format,
              stage: "fetching",
              percent: event.percent * 0.8,
            });
          } else if (event.type === "stage" && event.stage === "converting") {
            setPhase({ kind: "downloading", format, stage: "converting", percent: 88 });
          } else if (event.type === "error") {
            throw new Error(event.message);
          } else if (event.type === "done") {
            finished = true;
            if (event.downloadUrl) {
              const anchor = document.createElement("a");
              anchor.href = event.downloadUrl;
              anchor.download = event.filename;
              document.body.appendChild(anchor);
              anchor.click();
              anchor.remove();
            }
            setHistory((prev) =>
              [
                {
                  id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                  title: info.title,
                  type: FORMAT_META[format].type,
                  format,
                  resolution: FORMAT_META[format].resolution,
                  sizeBytes: event.sizeBytes,
                  destination: event.saved ? "music" : "browser",
                  at: Date.now(),
                } satisfies HistoryItem,
                ...prev,
              ].slice(0, 50),
            );
            setPhase({
              kind: "done",
              format,
              filename: event.filename,
              saved: event.saved,
            });
          }
        }
      }
      if (!finished) throw new Error("Download stream ended unexpectedly.");
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setPhase({ kind: "idle" });
        setNotice("Download cancelled.");
      } else {
        fail(err instanceof Error ? err.message : "Download failed.");
      }
    } finally {
      abortRef.current = null;
    }
  }

  const stageLabel =
    phase.kind === "downloading"
      ? phase.stage === "fetching"
        ? "Fetching stream…"
        : FORMAT_META[phase.format].type === "video"
          ? `Merging video + audio (${FORMAT_META[phase.format].label})…`
          : phase.format.startsWith("mp3")
            ? "Converting to MP3…"
            : "Extracting M4A…"
      : phase.kind === "done"
        ? "Ready"
        : null;

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-5xl min-w-0 flex-col px-4 py-6 sm:px-6 sm:py-10">
      {/* Header */}
      <header className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-3">
        <Logo className="min-w-0" />
        <span className="shrink-0 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-mono text-[10px] font-medium tracking-widest text-emerald-300">
          LOCAL ENGINE · NO ADS
        </span>
        <span className="ml-auto flex shrink-0 flex-wrap gap-1.5">
          <StatusPill label="yt-dlp" ready={status?.ytDlp ?? null} />
          <StatusPill label="ffmpeg" ready={status?.ffmpeg ?? null} />
        </span>
      </header>

      <p className="mt-6 text-sm leading-relaxed text-zinc-400">
        Paste a YouTube link, grab the audio or video. Everything runs on this machine
        with <span className="font-mono text-zinc-300">yt-dlp</span> +{" "}
        <span className="font-mono text-zinc-300">ffmpeg</span> — nothing is
        uploaded anywhere.
      </p>

      {engineMissing && (
        <div className="mt-4 flex min-w-0 items-start gap-2.5 rounded-xl border border-red-500/30 bg-red-500/10 p-3.5 text-sm text-red-200">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <p className="min-w-0">
            {!status?.ytDlp && (
              <>
                <span className="font-mono">yt-dlp</span> is missing. Install
                it (<span className="font-mono">pipx install yt-dlp</span> or{" "}
                <span className="font-mono">brew install yt-dlp</span>) and
                restart VibeGrab.{" "}
              </>
            )}
            {!status?.ffmpeg && (
              <>
                <span className="font-mono">ffmpeg</span> is missing. Install
                it (<span className="font-mono">brew install ffmpeg</span> /{" "}
                <span className="font-mono">winget install ffmpeg</span>) and
                restart VibeGrab.
              </>
            )}
          </p>
        </div>
      )}

      {/* URL input */}
      <motion.div animate={inputControls} className="mt-6 min-w-0">
        <label
          htmlFor="vibegrab-url"
          className="font-mono text-[11px] font-medium tracking-widest text-zinc-500"
        >
          YOUTUBE URL
        </label>
        <div className="mt-2 flex min-w-0 items-center gap-2 rounded-xl border border-line bg-surface p-1.5 focus-within:border-emerald-500/60">
          <input
            id="vibegrab-url"
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://www.youtube.com/watch?v=…"
            value={url}
            disabled={busy}
            onChange={(event) => {
              setUrl(event.target.value);
              if (phase.kind === "error" || phase.kind === "done") {
                setPhase({ kind: "idle" });
              }
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !busy) void handleFetchInfo();
            }}
            className="min-w-0 flex-1 bg-transparent px-2.5 py-2 text-base text-zinc-100 outline-none placeholder:text-zinc-600 disabled:opacity-50 sm:text-sm"
          />
          {url && !busy && (
            <button
              type="button"
              aria-label="Clear URL"
              onClick={() => {
                setUrl("");
                setInfo(null);
                setPhase({ kind: "idle" });
              }}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
            >
              <X className="h-4 w-4 shrink-0" />
            </button>
          )}
          <button
            type="button"
            onClick={() => void handlePaste()}
            disabled={busy}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-zinc-800 px-3 text-sm font-medium text-zinc-200 transition-colors hover:bg-zinc-700 disabled:opacity-50"
          >
            <ClipboardPaste className="h-4 w-4 shrink-0" />
            Paste
          </button>
        </div>
      </motion.div>

      {/* Fetch */}
      <button
        type="button"
        onClick={() => void handleFetchInfo()}
        disabled={busy || engineMissing || !url.trim()}
        className="mt-4 inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-zinc-100 px-4 text-sm font-semibold text-zinc-950 transition-colors hover:bg-white disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
      >
        {phase.kind === "fetching-info" ? (
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
        ) : (
          <Search className="h-4 w-4 shrink-0" />
        )}
        {phase.kind === "fetching-info"
          ? "Fetching…"
          : engineMissing
            ? "Install yt-dlp + ffmpeg first"
            : !url.trim()
              ? "Paste a URL to fetch info"
              : "Fetch Info"}
      </button>

      {notice && (
        <p className="mt-3 text-sm text-amber-300" role="status">
          {notice}
        </p>
      )}
      {phase.kind === "error" && (
        <p className="mt-3 flex min-w-0 items-start gap-2 text-sm text-red-300" role="alert">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="min-w-0">{phase.message}</span>
        </p>
      )}

      {/* Result: instant two-column download list */}
      <AnimatePresence mode="wait">
        {info && (
          <motion.section
            key={info.id + infoForUrl}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.25 }}
            className="mt-5 grid min-w-0 grid-cols-1 gap-5 rounded-2xl border border-line bg-surface p-4 sm:p-5 md:grid-cols-12"
          >
            {/* Left: thumbnail + meta */}
            <div className="min-w-0 md:col-span-5">
              <div className="aspect-video w-full overflow-hidden rounded-lg bg-zinc-900">
                {info.thumbnail ? (
                  // Plain img: thumbnail hosts vary and this is a local tool.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={info.thumbnail}
                    alt=""
                    className="h-full w-full object-cover"
                    loading="lazy"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center">
                    <Music2 className="h-10 w-10 shrink-0 text-zinc-700" />
                  </div>
                )}
              </div>
              <h2 className="mt-3 min-w-0 text-base font-semibold leading-snug text-zinc-100">
                {info.title}
              </h2>
              <p className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 text-sm text-zinc-400">
                <span className="min-w-0 truncate">{info.uploader}</span>
                <span className="shrink-0 rounded-full border border-line bg-zinc-900 px-2 py-0.5 font-mono text-[11px] tabular-nums text-zinc-300">
                  {formatDuration(info.duration)}
                </span>
              </p>

              {status?.hasLocalMusicDir === true && (
                <button
                  type="button"
                  role="switch"
                  aria-checked={saveToMusic}
                  disabled={busy}
                  onClick={() => setSaveToMusic((value) => !value)}
                  title="Audio downloads save straight into your local Music folder"
                  className="mt-4 inline-flex min-w-0 items-center gap-2.5 rounded-xl border border-line bg-zinc-900/60 px-3 py-2.5 text-left disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span
                    className={cn(
                      "relative h-5 w-9 shrink-0 rounded-full transition-colors",
                      saveToMusic ? "bg-emerald-400" : "bg-zinc-700",
                    )}
                  >
                    <motion.span
                      layout
                      transition={{ type: "spring", bounce: 0.25, duration: 0.35 }}
                      className={cn(
                        "absolute top-0.5 h-4 w-4 rounded-full bg-zinc-100",
                        saveToMusic ? "right-0.5" : "left-0.5",
                      )}
                    />
                  </span>
                  <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-zinc-200">
                    <FolderDown className="h-4 w-4 shrink-0" />
                    <span className="truncate">Save to Music folder</span>
                    <span className="shrink-0 font-mono text-[10px] tracking-widest text-zinc-500">
                      AUDIO
                    </span>
                  </span>
                </button>
              )}

              {previewStale && (
                <p className="mt-3 text-sm text-amber-300" role="status">
                  URL changed — fetch info again to refresh these options.
                </p>
              )}
              {phase.kind === "done" && (
                <p className="mt-3 min-w-0 truncate text-sm text-emerald-300">
                  {phase.saved
                    ? `Saved to Music folder: ${phase.filename}`
                    : `Downloaded: ${phase.filename}`}
                </p>
              )}
            </div>

            {/* Right: Audio + Video rows, ready to click */}
            <div className="min-w-0 md:col-span-7">
              {(
                [
                  { title: "Audio", icon: Music2, rows: AUDIO_ROWS },
                  { title: "Video", icon: Video, rows: VIDEO_ROWS },
                ] as const
              ).map((group, groupIndex) => {
                const GroupIcon = group.icon;
                return (
                  <div key={group.title} className={groupIndex > 0 ? "mt-5" : ""}>
                    <h3 className="flex items-center gap-2 font-mono text-[11px] font-medium tracking-widest text-zinc-500">
                      <GroupIcon className="h-4 w-4 shrink-0 text-emerald-300" />
                      {group.title.toUpperCase()}
                    </h3>
                    <ul className="mt-2 min-w-0 divide-y divide-line overflow-hidden rounded-xl border border-line bg-zinc-900/40">
                      {group.rows.map((row) => {
                        const estimate = info.estimates?.[row.value] ?? null;
                        const isActive =
                          phase.kind === "downloading" &&
                          phase.format === row.value;
                        const isDone =
                          phase.kind === "done" && phase.format === row.value;
                        return (
                          <li key={row.value} className="min-w-0 px-3 py-2.5">
                            <div className="flex min-w-0 items-center gap-3">
                              <span className="shrink-0 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 font-mono text-[11px] font-semibold tracking-wide text-emerald-300">
                                {row.badge}
                              </span>
                              <span className="min-w-0 flex-1 truncate font-mono text-sm tabular-nums text-zinc-200">
                                {row.quality}
                              </span>
                              <span className="shrink-0 font-mono text-[12px] tabular-nums text-zinc-500">
                                {estimate ? `≈ ${formatBytes(estimate)}` : "—"}
                              </span>
                              {isActive && (
                                <button
                                  type="button"
                                  onClick={() => abortRef.current?.abort()}
                                  className="inline-flex h-9 shrink-0 items-center rounded-lg border border-line px-2.5 text-xs font-medium text-zinc-300 transition-colors hover:border-red-500/50 hover:text-red-300"
                                >
                                  Cancel
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void handleDownload(row.value)}
                                disabled={busy || previewStale || engineMissing}
                                className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-emerald-400 px-3 text-sm font-semibold text-zinc-950 transition-colors hover:bg-emerald-300 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
                              >
                                {isActive ? (
                                  <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                                ) : isDone ? (
                                  <Check className="h-4 w-4 shrink-0" />
                                ) : (
                                  <Download className="h-4 w-4 shrink-0" />
                                )}
                                <span className="font-mono tabular-nums">
                                  {isActive
                                    ? `${Math.round(phase.percent)}%`
                                    : isDone
                                      ? "Done"
                                      : "Download"}
                                </span>
                              </button>
                            </div>
                            {isActive && (
                              <div className="mt-2.5 min-w-0">
                                <SegmentedProgress
                                  percent={phase.percent}
                                  active
                                />
                                <p className="mt-1.5 truncate font-mono text-[11px] tracking-wide text-zinc-500">
                                  {stageLabel}
                                </p>
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              })}
            </div>
          </motion.section>
        )}
      </AnimatePresence>

      {/* History */}
      <section className="mt-8 min-w-0">
        <div className="flex min-w-0 items-center gap-2">
          <History className="h-4 w-4 shrink-0 text-zinc-500" />
          <h2 className="text-sm font-semibold text-zinc-300">
            Download history
          </h2>
          <span className="font-mono text-[11px] tabular-nums text-zinc-600">
            {history.length}
          </span>
          {history.length > 0 && (
            <button
              type="button"
              onClick={() => setHistory([])}
              className="ml-auto shrink-0 rounded-lg px-2 py-1 text-xs font-medium text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
            >
              Clear all
            </button>
          )}
        </div>

        {history.length === 0 ? (
          <p className="mt-3 rounded-xl border border-dashed border-line px-4 py-6 text-center text-sm text-zinc-600">
            Nothing grabbed yet this session. Your downloads will show up here.
          </p>
        ) : (
          <ul className="mt-3 min-w-0 divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
            {history.map((item) => (
              <li
                key={item.id}
                className="flex min-w-0 items-center gap-3 px-3.5 py-3"
              >
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-zinc-800">
                  {item.type === "video" ? (
                    <Video className="h-4 w-4 shrink-0 text-emerald-300" />
                  ) : (
                    <Music2 className="h-4 w-4 shrink-0 text-emerald-300" />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-zinc-200">
                    {item.title}
                  </span>
                  <span className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] tabular-nums text-zinc-500">
                    <span className="shrink-0 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[9px] font-medium tracking-widest text-emerald-300">
                      {item.type.toUpperCase()}
                    </span>
                    <span>
                      {FORMAT_META[item.format].label} · {item.resolution} ·{" "}
                      {formatBytes(item.sizeBytes)} ·{" "}
                      {item.destination === "music"
                        ? "Saved to Music/"
                        : "Browser Download"}
                    </span>
                  </span>
                </span>
                <button
                  type="button"
                  aria-label={`Remove ${item.title} from history`}
                  onClick={() =>
                    setHistory((prev) => prev.filter((h) => h.id !== item.id))
                  }
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-red-300"
                >
                  <Trash2 className="h-4 w-4 shrink-0" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <footer className="mt-auto min-w-0 pt-10">
        <p className="text-center font-mono text-[11px] leading-relaxed text-zinc-600">
          Runs 100% locally · history stays in this browser · only download
          content you have the rights to.
        </p>
      </footer>
    </main>
  );
}
