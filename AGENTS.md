# VibeGrab — agent notes

Local-only YouTube audio/video downloader (Next.js App Router + TypeScript + Tailwind v4 + `motion/react` + `lucide-react`). Design follows Fullstack UI Architect v27 **scoped** to a single-focus AI/dev tool: obsidian canvas `#090B0E`, surface `#11141A`, 1px `#27272A` borders, one emerald accent, Inter + JetBrains Mono (`tabular-nums`), explicit icon sizing (`w-4 h-4 shrink-0`, never a global `svg { width: 100% }` rule), `min-w-0` anti-overflow at 360px+, one micro-interaction per element.

Deliberately NOT used: sidebar, analytics/charts, database/Prisma/SQLite (history lives in `localStorage`), serverless hosting assumptions.

Hard rules:

- Never execute shell strings. Binaries run via `spawn(cmd, argsArray)` only (`src/lib/server/yt.ts`).
- YouTube URLs must pass the host allowlist and be rebuilt as canonical `watch?v=<id>` before reaching yt-dlp.
- Never return absolute disk paths to the client; `/api/status` returns booleans only.
- Temp download files must always be cleaned up (one-time token pickup or 10-minute sweep).
- Validate with `npm run typecheck` and `npm run build` before finishing.
