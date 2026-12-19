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
  Search,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
import { Logo } from "@/components/logo";
import { cn, formatBytes, formatDuration } from "@/lib/utils";

type AudioFormat = "mp3" | "m4a" | "wav";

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
}

interface HistoryItem {
  id: string;
  title: string;
  format: AudioFormat;
  sizeBytes: number;
  destination: "browser" | "music";
  at: number;
}

type Phase =
  | { kind: "idle" }
  | { kind: "fetching-info" }
  | { kind: "downloading"; stage: "fetching" | "converting"; percent: number }
  | { kind: "done"; filename: string; saved: boolean }
  | { kind: "error"; message: string };

const FORMATS: { value: AudioFormat; label: string; hint: string }[] = [
  { value: "mp3", label: "MP3", hint: "320kbps" },
  { value: "m4a", label: "M4A", hint: "Original" },
  { value: "wav", label: "WAV", hint: "Lossless" },
];

const HISTORY_KEY = "vibegrab-history-v1";
const SEGMENTS = 24;

function loadHistory(): HistoryItem[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is HistoryItem =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as HistoryItem).id === "string" &&
        typeof (item as HistoryItem).title === "string",
    );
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
  const [format, setFormat] = useState<AudioFormat>("mp3");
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

  async function handleDownload() {
    if (!info || previewStale) return;
    setNotice(null);
    setPhase({ kind: "downloading", stage: "fetching", percent: 0 });
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch("/api/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: url.trim(),
          format,
          saveToMusic: saveToMusic && status?.hasLocalMusicDir === true,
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
              stage: "fetching",
              percent: event.percent * 0.8,
            });
          } else if (event.type === "stage" && event.stage === "converting") {
            setPhase({ kind: "downloading", stage: "converting", percent: 88 });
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
                  format,
                  sizeBytes: event.sizeBytes,
                  destination: event.saved ? "music" : "browser",
                  at: Date.now(),
                } satisfies HistoryItem,
                ...prev,
              ].slice(0, 50),
            );
            setPhase({
              kind: "done",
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
        : format === "mp3"
          ? "Converting to MP3…"
          : format === "wav"
            ? "Converting to WAV…"
            : "Extracting M4A…"
      : phase.kind === "done"
        ? "Ready"
        : null;

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-2xl min-w-0 flex-col px-4 py-6 sm:px-6 sm:py-10">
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
        Paste a YouTube link, grab the audio. Everything runs on this machine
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

      {/* Format + destination */}
      <div className="mt-4 flex min-w-0 flex-wrap items-center gap-3">
        <div
          role="radiogroup"
          aria-label="Audio format"
          className="flex shrink-0 rounded-xl border border-line bg-surface p-1"
        >
          {FORMATS.map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={format === option.value}
              disabled={busy}
              onClick={() => setFormat(option.value)}
              className={cn(
                "relative rounded-lg px-3 py-2 text-left transition-colors disabled:opacity-50",
                format === option.value
                  ? "text-zinc-950"
                  : "text-zinc-400 hover:text-zinc-100",
              )}
            >
              {format === option.value && (
                <motion.span
                  layoutId="format-pill"
                  className="absolute inset-0 rounded-lg bg-emerald-400"
                  transition={{ type: "spring", bounce: 0.18, duration: 0.45 }}
                />
              )}
              <span className="relative block text-sm font-semibold leading-none">
                {option.label}
              </span>
              <span
                className={cn(
                  "relative mt-1 block font-mono text-[10px] leading-none",
                  format === option.value ? "text-zinc-800" : "text-zinc-600",
                )}
              >
                {option.hint}
              </span>
            </button>
          ))}
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={saveToMusic}
          disabled={busy || status?.hasLocalMusicDir !== true}
          onClick={() => setSaveToMusic((value) => !value)}
          title={
            status?.hasLocalMusicDir
              ? "Save straight into your local Music folder"
              : "Set LOCAL_MUSIC_DIR in .env.local to enable"
          }
          className="inline-flex min-w-0 items-center gap-2.5 rounded-xl border border-line bg-surface px-3 py-2.5 text-left disabled:cursor-not-allowed disabled:opacity-50"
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
          <span className="min-w-0">
            <span className="flex items-center gap-1.5 text-sm font-medium text-zinc-200">
              <FolderDown className="h-4 w-4 shrink-0" />
              Save to Music folder
            </span>
            <span className="mt-0.5 block truncate font-mono text-[10px] text-zinc-500">
              {status === null
                ? "Checking LOCAL_MUSIC_DIR…"
                : status.hasLocalMusicDir
                  ? "LOCAL_MUSIC_DIR detected"
                  : "Set LOCAL_MUSIC_DIR in .env.local"}
            </span>
          </span>
        </button>
      </div>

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

      {/* Preview + download */}
      <AnimatePresence mode="wait">
        {info && (
          <motion.section
            key={info.id + infoForUrl}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.25 }}
            className="mt-5 min-w-0 overflow-hidden rounded-2xl border border-line bg-surface"
          >
            <div className="aspect-video w-full overflow-hidden bg-zinc-900">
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
            <div className="min-w-0 p-4">
              <h2 className="min-w-0 text-base font-semibold leading-snug text-zinc-100">
                {info.title}
              </h2>
              <p className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-zinc-400">
                <span className="min-w-0 truncate">{info.uploader}</span>
                <span aria-hidden="true" className="shrink-0 text-zinc-600">·</span>
                <span className="shrink-0 font-mono text-[13px] tabular-nums">
                  {formatDuration(info.duration)}
                </span>
                <span aria-hidden="true" className="shrink-0 text-zinc-600">·</span>
                <span className="shrink-0 font-mono text-[13px] uppercase">
                  {format}
                </span>
              </p>

              {(phase.kind === "downloading" || phase.kind === "done") && (
                <div className="mt-4 min-w-0">
                  <div className="mb-2 flex min-w-0 items-baseline justify-between gap-3">
                    <span className="min-w-0 truncate font-mono text-[11px] tracking-wide text-zinc-400">
                      {stageLabel}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-emerald-300">
                      {phase.kind === "done"
                        ? "100%"
                        : `${Math.round(phase.percent)}%`}
                    </span>
                  </div>
                  <SegmentedProgress
                    percent={phase.kind === "done" ? 100 : phase.percent}
                    active={phase.kind === "downloading"}
                  />
                  {phase.kind === "done" && (
                    <p className="mt-2 min-w-0 truncate text-sm text-emerald-300">
                      {phase.saved
                        ? `Saved to Music folder: ${phase.filename}`
                        : `Downloaded: ${phase.filename}`}
                    </p>
                  )}
                </div>
              )}

              <div className="mt-4 flex min-w-0 gap-2">
                <button
                  type="button"
                  onClick={() => void handleDownload()}
                  disabled={busy || previewStale || engineMissing}
                  className="inline-flex h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-400 px-4 text-sm font-semibold text-zinc-950 transition-colors hover:bg-emerald-300 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
                >
                  {phase.kind === "downloading" ? (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                  ) : phase.kind === "done" ? (
                    <Check className="h-4 w-4 shrink-0" />
                  ) : (
                    <Download className="h-4 w-4 shrink-0" />
                  )}
                  <span className="truncate">
                    {phase.kind === "downloading"
                      ? "Grabbing…"
                      : previewStale
                        ? "URL changed — fetch info again"
                        : `Download Audio · ${format.toUpperCase()}`}
                  </span>
                </button>
                {phase.kind === "downloading" && (
                  <button
                    type="button"
                    onClick={() => abortRef.current?.abort()}
                    className="inline-flex h-11 shrink-0 items-center rounded-xl border border-line px-4 text-sm font-medium text-zinc-300 transition-colors hover:border-red-500/50 hover:text-red-300"
                  >
                    Cancel
                  </button>
                )}
              </div>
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
                  <Music2 className="h-4 w-4 shrink-0 text-emerald-300" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-zinc-200">
                    {item.title}
                  </span>
                  <span className="mt-0.5 block font-mono text-[11px] tabular-nums text-zinc-500">
                    {item.format.toUpperCase()} · {formatBytes(item.sizeBytes)} ·{" "}
                    {item.destination === "music"
                      ? "Saved to Music/"
                      : "Browser Download"}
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
