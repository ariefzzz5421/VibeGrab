# VibeGrab — Local Audio & Video Downloader

One command bar: search a keyword on YouTube or paste a link (YouTube, TikTok, Instagram, Facebook). Grab audio as **MP3** (Best Compatibility) or **M4A Original** (Smallest Size) with embedded cover art + artist/title metadata and `Artist - Title` filenames, or video as **MP4**. Playlists load into a checklist with filters and a controlled batch queue (max 2 parallel) that saves into your Music folder subfolder or delivers one ZIP — 100% locally, with zero ads. VibeGrab is a small Next.js app that shells out to [`yt-dlp`](https://github.com/yt-dlp/yt-dlp) and [`ffmpeg`](https://ffmpeg.org/) **on your own machine**. Nothing is uploaded to any server; there are no accounts and no tracking.

## Requirements

Install these two tools and make sure they are on your `PATH`:

| Tool | macOS | Windows | Linux |
| --- | --- | --- | --- |
| yt-dlp | `brew install yt-dlp` | `winget install yt-dlp.yt-dlp` | `pipx install yt-dlp` |
| ffmpeg | `brew install ffmpeg` | `winget install Gyan.FFmpeg` | `sudo apt install ffmpeg` |

Node.js 20+ is required to run the app.

## Run it

```bash
npm install
npm run build
npm run start
# open http://localhost:3000
```

For development: `npm run dev`.

The header shows live `Ready` / `Missing` badges for `yt-dlp` and `ffmpeg`, checked automatically via `GET /api/status`.

## Save directly to your Music folder (optional)

Copy `.env.example` to `.env.local` and set an absolute path:

```bash
LOCAL_MUSIC_DIR=/Users/you/Music
```

Restart the app. In **Audio** mode, the **Save to Music folder** toggle becomes available; when on, finished files are copied straight into that folder (with a sanitized filename, never overwriting an existing file). When off, the file is delivered as a normal browser download. The absolute path is never sent to the browser — the API only reports whether it is configured.

## How it works

- `POST /api/search` / `POST /api/playlist` — YouTube keyword search (`ytsearch20:`) and playlist loading via `yt-dlp --flat-playlist --dump-json`, user input always after `--` as a single argv entry.
- `POST /api/info` — validates the URL against the platform host allowlist (YouTube, TikTok, Instagram, Facebook), rebuilds a canonical URL server-side, and runs `yt-dlp --dump-json --no-playlist` via `spawn` with an argument array (never a shell string).
- `POST /api/zip` — bundles finished batch downloads into one store-only ZIP.
- `POST /api/download` — streams NDJSON progress events (`fetching` percent from yt-dlp, then `converting`, then `done`) that drive the segmented progress bar. Media is written to a temp directory, then either copied into `LOCAL_MUSIC_DIR` or handed to the browser through a one-time token URL (`GET /api/file/[token]`). Temp files are always cleaned up.
- Download history is kept in `localStorage` only — no database.

## Safety notes

- Only `https://` URLs from the allowlisted platforms (YouTube incl. `music.youtube.com`/`youtu.be`, TikTok, Instagram, Facebook incl. `fb.watch`) are accepted; everything else is rejected before any process starts. Query strings/tracking parameters are stripped when the canonical URL is rebuilt.
- Optional cookies for age/login-gated content: set `YTDLP_COOKIES_BROWSER=edge` (or `chrome`/`firefox`) **or** `YTDLP_COOKIES_FILE=/path/to/cookies.txt` in `.env.local` (server-side only; the browser only sees a `cookies Ready` badge).
- Formats are allowlisted (`mp3`, `m4a`, `wav`, `mp4_1080`, `mp4_720`, `mp4_best`, `webm`).
- Filenames are sanitized (Windows-illegal characters and reserved names removed) and writes are verified to stay inside the Music folder.
- This is a **local tool**. Do not expose it to the public internet — anyone who can reach it can make your machine run yt-dlp. Only download content you have the rights to.
