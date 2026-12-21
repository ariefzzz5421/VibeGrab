"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useAnimationControls } from "motion/react";
import {
  Archive,
  Check,
  ClipboardPaste,
  Download,
  FolderDown,
  History,
  Link2,
  ListMusic,
  Loader2,
  Music2,
  RotateCcw,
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
  cookies?: boolean;
}

type Platform = "youtube" | "tiktok" | "instagram" | "facebook";
const PLATFORMS: { value: Platform; label: string; hosts: string[] }[] = [
  { value: "youtube", label: "YouTube", hosts: ["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"] },
  { value: "tiktok", label: "TikTok", hosts: ["tiktok.com", "www.tiktok.com", "vm.tiktok.com", "vt.tiktok.com"] },
  { value: "instagram", label: "Instagram", hosts: ["instagram.com", "www.instagram.com"] },
  { value: "facebook", label: "Facebook", hosts: ["facebook.com", "www.facebook.com", "m.facebook.com", "fb.watch"] },
];

function detectedPlatform(value: string): Platform | null {
  try {
    const host = new URL(value.trim()).hostname.toLowerCase();
    return PLATFORMS.find((option) => option.hosts.includes(host))?.value ?? null;
  } catch {
    return null;
  }
}

interface VideoInfo {
  id: string;
  title: string;
  uploader: string;
  artist: string;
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
  note?: string;
}

const AUDIO_ROWS: PresetRow[] = [
  { value: "mp3_320", badge: "MP3", quality: "320 kbps", note: "Best Compatibility" },
  { value: "mp3_256", badge: "MP3", quality: "256 kbps" },
  { value: "mp3_128", badge: "MP3", quality: "128 kbps" },
  { value: "m4a_original", badge: "M4A", quality: "Original", note: "Original · Smallest Size" },
];

type InputTab = "search" | "paste";
type SearchType = "tracks" | "playlists";
type DurationFilter = "all" | "short" | "long";

interface SearchItem {
  id: string;
  title: string;
  channel: string;
  artist: string;
  duration: number | null;
  thumbnail: string | null;
  url: string;
  itemCount: number | null;
}

interface BatchState {
  status: "queued" | "downloading" | "converting" | "done" | "failed";
  percent: number;
  filename?: string;
  downloadUrl?: string | null;
  saved?: boolean;
  error?: string;
}

const BATCH_FORMATS: { value: PresetFormat; label: string }[] = [
  { value: "mp3_320", label: "MP3 320 · Best Compatibility" },
  { value: "mp3_256", label: "MP3 256 kbps" },
  { value: "mp3_128", label: "MP3 128 kbps" },
  { value: "m4a_original", label: "M4A · Original · Smallest Size" },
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

  // Search / playlist / batch state
  const [tab, setTab] = useState<InputTab>("search");
  const [command, setCommand] = useState("");
  const [platform, setPlatform] = useState<Platform | null>(null);
  const [query, setQuery] = useState("");
  const [searchType, setSearchType] = useState<SearchType>("tracks");
  const [searching, setSearching] = useState(false);
  const [searchItems, setSearchItems] = useState<SearchItem[] | null>(null);
  const [searchTitle, setSearchTitle] = useState("");
  const [searchIsPlaylist, setSearchIsPlaylist] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [filterText, setFilterText] = useState("");
  const [durationFilter, setDurationFilter] = useState<DurationFilter>("all");
  const [officialOnly, setOfficialOnly] = useState(false);
  const [batchFormat, setBatchFormat] = useState<PresetFormat>("mp3_320");
  const [subfolder, setSubfolder] = useState("");
  const [batchSaveMusic, setBatchSaveMusic] = useState(true);
  const [queue, setQueue] = useState<Record<string, BatchState>>({});
  const [batchRunning, setBatchRunning] = useState(false);
  const [zipDone, setZipDone] = useState(false);
  const batchAbortRef = useRef<Set<AbortController>>(new Set());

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
        setNotice("Clipboard is empty — copy a YouTube, TikTok, Instagram, or Facebook link first.");
      }
    } catch {
      setNotice("Clipboard access was blocked. Paste the link manually (Ctrl+V).");
    }
  }

  async function handleFetchInfo(urlOverride?: string) {
    const targetUrl = (urlOverride ?? url).trim();
    if (!targetUrl) {
      fail("Paste a YouTube, TikTok, Instagram, or Facebook URL first.");
      return;
    }
    setNotice(null);
    setPhase({ kind: "fetching-info" });
    try {
      const res = await fetch("/api/info", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: targetUrl }),
      });
      const data = (await res.json()) as VideoInfo & { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Could not fetch video info.");
      setInfo(data);
      setInfoForUrl(targetUrl);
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


  const commandIsUrl = /^https?:\/\/\S+$/i.test(command.trim());

  async function handleCommand() {
    const value = command.trim();
    if (!value) {
      fail("Type a keyword or paste a link first.");
      return;
    }
    if (/^https?:\/\/\S+$/i.test(value)) {
      setUrl(value);
      setTab("paste");
      await handleFetchInfo(value);
      return;
    }
    if (platform && platform !== "youtube") {
      const label = PLATFORMS.find((option) => option.value === platform)?.label ?? platform;
      setNotice(
        `${label} keyword search is not available — paste a video/reel URL instead. Keyword search runs on YouTube.`,
      );
      return;
    }
    setQuery(value);
    setTab("search");
    await handleSearch(value);
  }

  async function handleCommandPaste() {
    setNotice(null);
    try {
      const text = await navigator.clipboard.readText();
      if (text.trim()) setCommand(text.trim());
      else setNotice("Clipboard is empty — copy a link first.");
    } catch {
      setNotice("Clipboard access was blocked. Paste manually (Ctrl+V).");
    }
  }

  const playlistIdInUrl = useMemo(() => {
    try {
      const parsed = new URL(url.trim());
      const list = parsed.searchParams.get("list");
      return list && /^[A-Za-z0-9_-]{8,64}$/.test(list) ? list : null;
    } catch {
      return null;
    }
  }, [url]);

  const filteredItems = useMemo(() => {
    if (!searchItems) return [];
    const needle = filterText.trim().toLowerCase();
    return searchItems.filter((item) => {
      if (
        needle &&
        !`${item.title} ${item.channel}`.toLowerCase().includes(needle)
      ) {
        return false;
      }
      if (durationFilter === "short" && (item.duration === null || item.duration >= 360)) {
        return false;
      }
      if (durationFilter === "long" && (item.duration === null || item.duration <= 600)) {
        return false;
      }
      if (
        officialOnly &&
        !/-\s*topic$/i.test(item.channel) &&
        !/official/i.test(item.channel)
      ) {
        return false;
      }
      return true;
    });
  }, [searchItems, filterText, durationFilter, officialOnly]);

  const selectedItems = useMemo(
    () => (searchItems ?? []).filter((item) => selected.includes(item.id)),
    [searchItems, selected],
  );
  const doneTokens = Object.values(queue).flatMap((state) => {
    if (state.status !== "done" || !state.downloadUrl) return [];
    const token = state.downloadUrl.split("/").pop();
    return token ? [token] : [];
  });

  function resetSearchResults(items: SearchItem[], title: string, isPlaylist: boolean) {
    setSearchItems(items);
    setSearchTitle(title);
    setSearchIsPlaylist(isPlaylist);
    setSelected([]);
    setQueue({});
    setZipDone(false);
    setFilterText("");
  }

  async function handleSearch(queryOverride?: string) {
    const targetQuery = (queryOverride ?? query).trim();
    if (!targetQuery) {
      fail("Type a keyword first.");
      return;
    }
    setNotice(null);
    setSearching(true);
    setPhase({ kind: "idle" });
    try {
      const res = await fetch("/api/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: targetQuery, type: searchType }),
      });
      const data = (await res.json()) as { items?: SearchItem[]; error?: string };
      if (!res.ok) throw new Error(data.error ?? "Search failed.");
      resetSearchResults(
        data.items ?? [],
        searchType === "playlists" ? `Playlists · ${targetQuery}` : targetQuery,
        false,
      );
      if (!subfolder) setSubfolder(targetQuery);
    } catch (err) {
      fail(err instanceof Error ? err.message : "Search failed.");
    } finally {
      setSearching(false);
    }
  }

  async function loadPlaylist(playlistUrl: string, title: string) {
    setNotice(null);
    setSearching(true);
    setTab("search");
    try {
      const res = await fetch("/api/playlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: playlistUrl }),
      });
      const data = (await res.json()) as { items?: SearchItem[]; error?: string };
      if (!res.ok) throw new Error(data.error ?? "Could not load playlist.");
      resetSearchResults(data.items ?? [], title, true);
      if (!subfolder) setSubfolder(title);
    } catch (err) {
      fail(err instanceof Error ? err.message : "Could not load playlist.");
    } finally {
      setSearching(false);
    }
  }

  async function downloadBatchItem(item: SearchItem): Promise<void> {
    const controller = new AbortController();
    batchAbortRef.current.add(controller);
    const saveMusic =
      batchSaveMusic && status?.hasLocalMusicDir === true;
    setQueue((prev) => ({
      ...prev,
      [item.id]: { status: "downloading", percent: 0 },
    }));
    try {
      const res = await fetch("/api/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: item.url,
          format: batchFormat,
          saveToMusic: saveMusic,
          subfolder: saveMusic ? subfolder.trim() || null : null,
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
            setQueue((prev) => ({
              ...prev,
              [item.id]: { status: "downloading", percent: event.percent },
            }));
          } else if (event.type === "stage") {
            setQueue((prev) => ({
              ...prev,
              [item.id]: { status: "converting", percent: 100 },
            }));
          } else if (event.type === "error") {
            throw new Error(event.message);
          } else if (event.type === "done") {
            finished = true;
            setQueue((prev) => ({
              ...prev,
              [item.id]: {
                status: "done",
                percent: 100,
                filename: event.filename,
                downloadUrl: event.downloadUrl,
                saved: event.saved,
              },
            }));
            setHistory((prev) =>
              [
                {
                  id: `${Date.now()}-${item.id}`,
                  title: item.title,
                  type: "audio" as Mode,
                  format: batchFormat,
                  resolution: FORMAT_META[batchFormat].resolution,
                  sizeBytes: event.sizeBytes,
                  destination: event.saved ? ("music" as const) : ("browser" as const),
                  at: Date.now(),
                } satisfies HistoryItem,
                ...prev,
              ].slice(0, 50),
            );
          }
        }
      }
      if (!finished) throw new Error("Download stream ended unexpectedly.");
    } catch (err) {
      setQueue((prev) => ({
        ...prev,
        [item.id]: {
          status: "failed",
          percent: 0,
          error:
            err instanceof DOMException && err.name === "AbortError"
              ? "Cancelled"
              : err instanceof Error
                ? err.message
                : "Download failed.",
        },
      }));
    } finally {
      batchAbortRef.current.delete(controller);
    }
  }

  async function runBatch(items: SearchItem[]) {
    if (items.length === 0 || batchRunning) return;
    setNotice(null);
    setZipDone(false);
    setBatchRunning(true);
    setQueue((prev) => {
      const next = { ...prev };
      for (const item of items) next[item.id] = { status: "queued", percent: 0 };
      return next;
    });
    const pending = [...items];
    // Controlled queue: at most 2 downloads in parallel.
    const workers = Array.from({ length: Math.min(2, pending.length) }, async () => {
      for (;;) {
        const item = pending.shift();
        if (!item) return;
        await downloadBatchItem(item);
      }
    });
    await Promise.all(workers);
    setBatchRunning(false);
  }

  async function handleDownloadZip() {
    if (doneTokens.length === 0) return;
    try {
      const res = await fetch("/api/zip", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tokens: doneTokens,
          filename: searchTitle || "VibeGrab",
        }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? "Could not build ZIP.");
      }
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = `${searchTitle || "VibeGrab"}.zip`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(objectUrl);
      setZipDone(true);
    } catch (err) {
      fail(err instanceof Error ? err.message : "Could not build ZIP.");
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
          {status?.cookies && <StatusPill label="cookies" ready />}
        </span>
      </header>

      <p className="mt-6 text-sm leading-relaxed text-zinc-400">
        Search a keyword on YouTube or paste a YouTube, TikTok, Instagram, or Facebook link, grab the audio or video. Everything runs on this machine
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


      {/* Unified command bar: keyword search OR paste a link */}
      <motion.div animate={inputControls} className="mt-6 min-w-0">
        <label
          htmlFor="vibegrab-command"
          className="font-mono text-[11px] font-medium tracking-widest text-zinc-500"
        >
          SEARCH OR PASTE LINK
        </label>
        <div className="mt-2 flex min-w-0 items-center gap-2 rounded-xl border border-line bg-surface p-1.5 focus-within:border-emerald-500/60">
          <input
            id="vibegrab-command"
            type="text"
            autoComplete="off"
            spellCheck={false}
            placeholder="Paste link YouTube, TikTok, IG, FB — atau ketik judul/artis..."
            value={command}
            disabled={busy || searching || batchRunning}
            onChange={(event) => {
              setCommand(event.target.value);
              if (phase.kind === "error" || phase.kind === "done") {
                setPhase({ kind: "idle" });
              }
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !busy && !searching) void handleCommand();
            }}
            className="min-w-0 flex-1 bg-transparent px-2.5 py-2 text-base text-zinc-100 outline-none placeholder:text-zinc-600 disabled:opacity-50 sm:text-sm"
          />
          {command && !busy && !searching && (
            <button
              type="button"
              aria-label="Clear"
              onClick={() => {
                setCommand("");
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
            onClick={() => void handleCommandPaste()}
            disabled={busy || searching}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-zinc-800 px-3 text-sm font-medium text-zinc-200 transition-colors hover:bg-zinc-700 disabled:opacity-50"
          >
            <ClipboardPaste className="h-4 w-4 shrink-0" />
            <span className="hidden sm:inline">Paste</span>
          </button>
          <button
            type="button"
            onClick={() => void handleCommand()}
            disabled={busy || searching || engineMissing || !command.trim()}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-emerald-400 px-3 text-sm font-semibold text-zinc-950 transition-colors hover:bg-emerald-300 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
          >
            {searching || phase.kind === "fetching-info" ? (
              <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
            ) : commandIsUrl ? (
              <Link2 className="h-4 w-4 shrink-0" />
            ) : (
              <Search className="h-4 w-4 shrink-0" />
            )}
            {commandIsUrl ? "Fetch" : "Search"}
          </button>
        </div>
        <div className="mt-2 flex min-w-0 flex-wrap items-center gap-1.5" aria-label="Platform">
          <span className="shrink-0 font-mono text-[10px] font-medium tracking-widest text-zinc-600">
            KOMPATIBEL DENGAN
          </span>
          {PLATFORMS.map((option) => {
            const active = (detectedPlatform(command) ?? platform) === option.value;
            return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              onClick={() => setPlatform((prev) => (prev === option.value ? null : option.value))}
              className={cn(
                "h-8 shrink-0 rounded-full border px-3 text-xs font-medium transition-colors",
                active
                  ? "border-emerald-400/70 bg-emerald-500/10 text-emerald-300 shadow-[0_0_12px_rgba(52,211,153,0.25)]"
                  : "border-line text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100",
              )}
            >
              {option.label}
            </button>
            );
          })}
          <span className="min-w-0 text-[11px] text-zinc-600">
            {platform && platform !== "youtube"
              ? "Paste a URL — keyword search runs on YouTube"
              : "Links auto-detect the platform"}
          </span>
        </div>
      </motion.div>

      {tab === "search" && (
        <section className="mt-4 min-w-0">
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
            <div className="flex shrink-0 gap-1 rounded-xl border border-line bg-surface p-1" aria-label="Search type">
              {(
                [
                  { value: "tracks", label: "Tracks" },
                  { value: "playlists", label: "Playlists" },
                ] as const
              ).map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={searchType === option.value}
                  onClick={() => setSearchType(option.value)}
                  className={cn(
                    "h-9 rounded-lg px-3 text-sm font-medium transition-colors",
                    searchType === option.value
                      ? "bg-zinc-100 text-zinc-950"
                      : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100",
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          {searchItems !== null && (
            <div className="mt-4 min-w-0 rounded-2xl border border-line bg-surface p-4 sm:p-5">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <ListMusic className="h-4 w-4 shrink-0 text-emerald-300" />
                <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-zinc-100">
                  {searchTitle}
                </h2>
                <span className="shrink-0 font-mono text-[11px] tabular-nums text-zinc-500">
                  {filteredItems.length} / {searchItems.length}
                </span>
              </div>

              {!searchIsPlaylist && searchType === "playlists" && !batchRunning && selected.length === 0 && queue && Object.keys(queue).length === 0 ? (
                <p className="mt-2 text-xs text-zinc-500">
                  Tap a playlist to load its tracks.
                </p>
              ) : null}

              {/* Filters */}
              <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2">
                <input
                  type="search"
                  placeholder="Filter title…"
                  value={filterText}
                  onChange={(event) => setFilterText(event.target.value)}
                  className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-zinc-900/60 px-3 text-sm text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-emerald-500/60"
                  aria-label="Filter results"
                />
                <select
                  value={durationFilter}
                  onChange={(event) => setDurationFilter(event.target.value as DurationFilter)}
                  className="h-9 shrink-0 rounded-lg border border-line bg-zinc-900 px-2 text-sm text-zinc-200 outline-none"
                  aria-label="Duration filter"
                >
                  <option value="all">All durations</option>
                  <option value="short">&lt; 6 menit</option>
                  <option value="long">Full / Mix &gt; 10 menit</option>
                </select>
                <button
                  type="button"
                  aria-pressed={officialOnly}
                  onClick={() => setOfficialOnly((value) => !value)}
                  className={cn(
                    "h-9 shrink-0 rounded-lg border px-3 text-xs font-medium transition-colors",
                    officialOnly
                      ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-300"
                      : "border-line text-zinc-400 hover:bg-zinc-800",
                  )}
                >
                  Official / Topic Only
                </button>
              </div>

              {/* Selection + batch controls */}
              <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={batchRunning}
                  onClick={() =>
                    setSelected((prev) => [
                      ...new Set([...prev, ...filteredItems.map((item) => item.id)]),
                    ])
                  }
                  className="h-9 shrink-0 rounded-lg bg-zinc-800 px-3 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-700 disabled:opacity-50"
                >
                  Select All
                </button>
                <button
                  type="button"
                  disabled={batchRunning}
                  onClick={() => setSelected([])}
                  className="h-9 shrink-0 rounded-lg bg-zinc-800 px-3 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-700 disabled:opacity-50"
                >
                  Clear
                </button>
                <span className="shrink-0 font-mono text-[12px] tabular-nums text-zinc-400">
                  {selected.length} lagu dipilih
                </span>
                <select
                  value={batchFormat}
                  disabled={batchRunning}
                  onChange={(event) => setBatchFormat(event.target.value as PresetFormat)}
                  className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-zinc-900 px-2 text-sm text-zinc-200 outline-none disabled:opacity-50 sm:flex-none"
                  aria-label="Batch format"
                >
                  {BATCH_FORMATS.map((format) => (
                    <option key={format.value} value={format.value}>
                      {format.label}
                    </option>
                  ))}
                </select>
              </div>

              {status?.hasLocalMusicDir === true && (
                <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={batchSaveMusic}
                    disabled={batchRunning}
                    onClick={() => setBatchSaveMusic((value) => !value)}
                    className={cn(
                      "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors disabled:opacity-50",
                      batchSaveMusic
                        ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-300"
                        : "border-line text-zinc-400 hover:bg-zinc-800",
                    )}
                  >
                    <FolderDown className="h-4 w-4 shrink-0" />
                    Save to Music folder
                  </button>
                  {batchSaveMusic && (
                    <input
                      type="text"
                      placeholder="Subfolder (opsional)"
                      value={subfolder}
                      disabled={batchRunning}
                      onChange={(event) => setSubfolder(event.target.value)}
                      className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-zinc-900/60 px-3 text-sm text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-emerald-500/60 disabled:opacity-50"
                      aria-label="Music subfolder"
                    />
                  )}
                </div>
              )}

              <div className="mt-3 flex min-w-0 flex-wrap gap-2">
                <button
                  type="button"
                  disabled={batchRunning || selectedItems.length === 0 || engineMissing}
                  onClick={() => void runBatch(selectedItems)}
                  className="inline-flex h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-400 px-4 text-sm font-semibold text-zinc-950 transition-colors hover:bg-emerald-300 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
                >
                  {batchRunning ? (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                  ) : (
                    <Download className="h-4 w-4 shrink-0" />
                  )}
                  <span className="truncate">
                    {batchRunning
                      ? "Downloading queue…"
                      : `Download ${selectedItems.length} Selected`}
                  </span>
                </button>
                {batchRunning && (
                  <button
                    type="button"
                    onClick={() => {
                      for (const controller of batchAbortRef.current) controller.abort();
                    }}
                    className="inline-flex h-11 shrink-0 items-center rounded-xl border border-line px-3 text-sm font-medium text-zinc-300 transition-colors hover:border-red-500/50 hover:text-red-300"
                  >
                    Cancel
                  </button>
                )}
                {!batchRunning && doneTokens.length > 0 && !zipDone && (
                  <button
                    type="button"
                    onClick={() => void handleDownloadZip()}
                    className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl bg-zinc-100 px-3 text-sm font-semibold text-zinc-950 transition-colors hover:bg-white"
                  >
                    <Archive className="h-4 w-4 shrink-0" />
                    ZIP ({doneTokens.length})
                  </button>
                )}
                {zipDone && (
                  <span className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 text-sm font-medium text-emerald-300">
                    <Check className="h-4 w-4 shrink-0" />
                    ZIP downloaded
                  </span>
                )}
              </div>

              {filteredItems.length === 0 ? (
                <p className="mt-4 rounded-xl border border-dashed border-line px-4 py-6 text-center text-sm text-zinc-600">
                  No results match. Try another keyword or loosen the filters.
                </p>
              ) : (
                <ul className="mt-4 min-w-0 divide-y divide-line overflow-hidden rounded-xl border border-line bg-zinc-900/40">
                  {filteredItems.map((item) => {
                    const state = queue[item.id];
                    const isPlaylistRow =
                      !searchIsPlaylist && searchType === "playlists" && Object.keys(queue).length === 0;
                    return (
                      <li key={item.id} className="min-w-0 px-3 py-2.5">
                        <div className="flex min-w-0 items-center gap-3">
                          {!isPlaylistRow && (
                            <input
                              type="checkbox"
                              checked={selected.includes(item.id)}
                              disabled={batchRunning}
                              onChange={(event) =>
                                setSelected((prev) =>
                                  event.target.checked
                                    ? [...prev, item.id]
                                    : prev.filter((id) => id !== item.id),
                                )
                              }
                              className="h-5 w-5 shrink-0 accent-emerald-400"
                              aria-label={`Select ${item.title}`}
                            />
                          )}
                          <span className="h-11 w-11 shrink-0 overflow-hidden rounded-lg bg-zinc-800">
                            {item.thumbnail ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={item.thumbnail}
                                alt=""
                                loading="lazy"
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <span className="flex h-full w-full items-center justify-center">
                                <Music2 className="h-4 w-4 shrink-0 text-zinc-600" />
                              </span>
                            )}
                          </span>
                          <span className="min-w-0 flex-1">
                            {isPlaylistRow ? (
                              <button
                                type="button"
                                onClick={() => void loadPlaylist(item.url, item.title)}
                                className="block w-full min-w-0 truncate text-left text-sm font-medium text-zinc-100 hover:text-emerald-300"
                              >
                                {item.title}
                              </button>
                            ) : (
                              <span className="block truncate text-sm font-medium text-zinc-100">
                                {item.title}
                              </span>
                            )}
                            <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 font-mono text-[11px] tabular-nums text-zinc-500">
                              <span className="min-w-0 truncate">{item.artist || item.channel}</span>
                              {item.duration !== null && <span>{formatDuration(item.duration)}</span>}
                              {item.itemCount !== null && <span>{item.itemCount} lagu</span>}
                            </span>
                          </span>
                          {state && (
                            <span
                              className={cn(
                                "shrink-0 font-mono text-[11px] tabular-nums",
                                state.status === "done" && "text-emerald-300",
                                state.status === "failed" && "text-red-300",
                                state.status !== "done" && state.status !== "failed" && "text-zinc-400",
                              )}
                            >
                              {state.status === "queued" && "Queued"}
                              {state.status === "downloading" && `${Math.round(state.percent)}%`}
                              {state.status === "converting" && "Converting…"}
                              {state.status === "done" && (state.saved ? "Saved ✓" : "Done ✓")}
                              {state.status === "failed" && "Failed"}
                            </span>
                          )}
                          {state?.status === "failed" && !batchRunning && (
                            <button
                              type="button"
                              onClick={() => void runBatch([item])}
                              className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg bg-zinc-800 px-2.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-700"
                            >
                              <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                              Retry
                            </button>
                          )}
                          {state?.status === "done" && state.downloadUrl && !zipDone && (
                            <a
                              href={state.downloadUrl}
                              download={state.filename}
                              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-zinc-800 text-zinc-200 transition-colors hover:bg-zinc-700"
                              aria-label={`Download ${state.filename ?? item.title}`}
                            >
                              <Download className="h-4 w-4 shrink-0" />
                            </a>
                          )}
                        </div>
                        {(state?.status === "downloading" || state?.status === "converting") && (
                          <div className="mt-2 min-w-0">
                            <SegmentedProgress
                              percent={state.status === "converting" ? 92 : state.percent * 0.85}
                              active
                            />
                          </div>
                        )}
                        {state?.status === "failed" && state.error && (
                          <p className="mt-1.5 truncate text-xs text-red-300">{state.error}</p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </section>
      )}

      {tab === "paste" && (
        <>
      {playlistIdInUrl && (
        <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5">
          <ListMusic className="h-4 w-4 shrink-0 text-amber-300" />
          <span className="min-w-0 flex-1 text-sm text-amber-200">
            Playlist / Mix terdeteksi
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleFetchInfo()}
            className="h-9 shrink-0 rounded-lg bg-zinc-100 px-3 text-xs font-semibold text-zinc-950 transition-colors hover:bg-white disabled:opacity-50"
          >
            Ambil 1 Lagu Ini
          </button>
          <button
            type="button"
            disabled={searching}
            onClick={() =>
              void loadPlaylist(
                `https://www.youtube.com/playlist?list=${playlistIdInUrl}`,
                "Playlist",
              )
            }
            className="h-9 shrink-0 rounded-lg bg-amber-400 px-3 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-300 disabled:opacity-50"
          >
            Muat Daftar Lagu Playlist
          </button>
        </div>
      )}
        </>
      )}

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
              <div className="flex min-w-0 items-start gap-3.5">
                <div className="relative aspect-square w-32 shrink-0 overflow-hidden rounded-xl bg-white sm:w-40">
                  {info.thumbnail ? (
                    // Square cover art (YouTube Music) fills edge-to-edge;
                    // 16:9 thumbs letterbox on white instead of grey bars.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={info.thumbnail}
                      alt=""
                      className="h-full w-full object-contain"
                      loading="lazy"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center bg-zinc-900">
                      <Music2 className="h-10 w-10 shrink-0 text-zinc-700" />
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <h2 className="min-w-0 text-base font-semibold leading-snug text-zinc-100">
                    {info.title}
                  </h2>
                  <p className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 text-sm text-zinc-400">
                    <span className="min-w-0 truncate">{info.artist}</span>
                    <span className="shrink-0 rounded-full border border-line bg-zinc-900 px-2 py-0.5 font-mono text-[11px] tabular-nums text-zinc-300">
                      {formatDuration(info.duration)}
                    </span>
                  </p>
                </div>
              </div>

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
                              <span className="min-w-0 flex-1">
                                <span className="block truncate font-mono text-sm tabular-nums text-zinc-200">
                                  {row.quality}
                                </span>
                                {row.note && (
                                  <span className="block truncate text-[11px] text-emerald-300/90">
                                    {row.note}
                                  </span>
                                )}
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
