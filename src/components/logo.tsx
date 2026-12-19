import { cn } from "@/lib/utils";

/**
 * VibeGrab mark: sound-wave bars pulled down into a grab arrow,
 * inside a rounded obsidian tile. Pure inline SVG, explicit sizing.
 */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
      className={cn("h-9 w-9 shrink-0", className)}
    >
      <rect width="48" height="48" rx="11" fill="#11141A" />
      <rect
        x="0.75"
        y="0.75"
        width="46.5"
        height="46.5"
        rx="10.25"
        stroke="#27272A"
        strokeWidth="1.5"
      />
      {/* waveform bars */}
      <rect x="10" y="17" width="3.5" height="14" rx="1.75" fill="#3F3F46" />
      <rect x="16.5" y="12" width="3.5" height="24" rx="1.75" fill="#10B981" />
      <rect x="23" y="15.5" width="3.5" height="17" rx="1.75" fill="#34D399" />
      {/* grab arrow */}
      <path
        d="M33.5 12v13.5m0 0 5-5m-5 5-5-5"
        stroke="#F4F4F5"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M28.5 33.5h10"
        stroke="#10B981"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-2.5", className)}>
      <LogoMark />
      <span className="truncate text-lg font-bold tracking-tight text-zinc-100">
        Vibe<span className="text-emerald-400">Grab</span>
      </span>
    </span>
  );
}
