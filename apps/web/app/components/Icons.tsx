'use client';

/**
 * Unified crisp SVG icon set (Lucide / Persian-Labs inspired, 24×24 viewBox,
 * 1.8px rounded strokes) so Kanzhe Web never relies on inconsistent OS emojis
 * for navigation or player transport controls.
 */
import type { SVGProps } from 'react';

export type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Svg({ size = 18, children, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ flexShrink: 0, display: 'inline-block', verticalAlign: 'middle', ...rest.style }}
      {...rest}
    >
      {children}
    </svg>
  );
}

/** Kanzhe brand mark: an open vinyl arc, three stems and the needle dot. */
export function BrandMark({ size = 18, ...rest }: IconProps) {
  return (
    <Svg size={size} strokeWidth={1.9} {...rest}>
      <path d="M5 17.5a8.5 8.5 0 1 1 14 0" />
      <path d="M8.5 14.5v-5M12 17V7M15.5 14.5v-4" />
      <circle cx="12" cy="19.5" r="1.2" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function IconHome(p: IconProps) {
  return <Svg {...p}><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V20a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1V9.5" /></Svg>;
}
export function IconRadio(p: IconProps) {
  return <Svg {...p}><circle cx="12" cy="12" r="2" /><path d="M16.2 7.8a6 6 0 0 1 0 8.4" /><path d="M7.8 16.2a6 6 0 0 1 0-8.4" /><path d="M19.1 4.9a10 10 0 0 1 0 14.2" /><path d="M4.9 19.1a10 10 0 0 1 0-14.2" /></Svg>;
}
export function IconSparkles(p: IconProps) {
  return <Svg {...p}><path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z" /><path d="M5 3v4M3 5h4M19 17v4M17 19h4" /></Svg>;
}
export function IconMusic(p: IconProps) {
  return <Svg {...p}><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></Svg>;
}
export function IconDisc(p: IconProps) {
  return <Svg {...p}><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="2.5" /></Svg>;
}
export function IconMic(p: IconProps) {
  return <Svg {...p}><rect x="9" y="2" width="6" height="11" rx="3" /><path d="M5 10a7 7 0 0 0 14 0" /><path d="M12 17v5M8 22h8" /></Svg>;
}
export function IconHeadphones(p: IconProps) {
  return <Svg {...p}><path d="M3 14v-2a9 9 0 0 1 18 0v2" /><path d="M21 15a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3Z" /><path d="M3 15a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3Z" /></Svg>;
}
export function IconGlobe(p: IconProps) {
  return <Svg {...p}><circle cx="12" cy="12" r="9" /><path d="M3 12h18" /><path d="M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18Z" /></Svg>;
}
export function IconChart(p: IconProps) {
  return <Svg {...p}><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></Svg>;
}
export function IconUser(p: IconProps) {
  return <Svg {...p}><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></Svg>;
}
export function IconSettings(p: IconProps) {
  return <Svg {...p}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9c.2.58.74.98 1.36 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" /></Svg>;
}
export function IconSearch(p: IconProps) {
  return <Svg {...p}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></Svg>;
}
export function IconPin(p: IconProps) {
  return <Svg {...p}><path d="m12 17 0 5" /><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" /></Svg>;
}
export function IconPlay(p: IconProps) {
  return <Svg {...p} fill="currentColor" stroke="none"><polygon points="6 4 20 12 6 20 6 4" /></Svg>;
}
export function IconPause(p: IconProps) {
  return <Svg {...p} fill="currentColor" stroke="none"><rect x="6" y="4" width="4" height="16" rx="1" /><rect x="14" y="4" width="4" height="16" rx="1" /></Svg>;
}
export function IconPrev(p: IconProps) {
  return <Svg {...p}><polygon points="19 20 9 12 19 4 19 20" fill="currentColor" /><line x1="5" y1="19" x2="5" y2="5" /></Svg>;
}
export function IconNext(p: IconProps) {
  return <Svg {...p}><polygon points="5 4 15 12 5 20 5 4" fill="currentColor" /><line x1="19" y1="5" x2="19" y2="19" /></Svg>;
}
export function IconShuffle(p: IconProps) {
  return <Svg {...p}><path d="M16 3h5v5" /><path d="M4 20 21 3" /><path d="M21 16v5h-5" /><path d="M15 15 21 21" /><path d="M4 4l5 5" /></Svg>;
}
export function IconRepeat(p: IconProps) {
  return <Svg {...p}><path d="m17 2 4 4-4 4" /><path d="M3 11v-1a4 4 0 0 1 4-4h14" /><path d="m7 22-4-4 4-4" /><path d="M21 13v1a4 4 0 0 1-4 4H3" /></Svg>;
}
export function IconList(p: IconProps) {
  return <Svg {...p}><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" /></Svg>;
}
export function IconDownload(p: IconProps) {
  return <Svg {...p}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></Svg>;
}
export function IconLyrics(p: IconProps) {
  return <Svg {...p}><path d="M4 6h16M4 12h10M4 18h7" /><circle cx="18" cy="16" r="2.5" /><path d="M20.5 16V10l-3 1" /></Svg>;
}
export function IconSliders(p: IconProps) {
  return <Svg {...p}><line x1="4" y1="21" x2="4" y2="14" /><line x1="4" y1="10" x2="4" y2="3" /><line x1="12" y1="21" x2="12" y2="12" /><line x1="12" y1="8" x2="12" y2="3" /><line x1="20" y1="21" x2="20" y2="16" /><line x1="20" y1="12" x2="20" y2="3" /><line x1="2" y1="14" x2="6" y2="14" /><line x1="10" y1="8" x2="14" y2="8" /><line x1="18" y1="16" x2="22" y2="16" /></Svg>;
}
export function IconMaximize(p: IconProps) {
  return <Svg {...p}><polyline points="15 3 21 3 21 9" /><polyline points="9 21 3 21 3 15" /><line x1="21" y1="3" x2="14" y2="10" /><line x1="3" y1="21" x2="10" y2="14" /></Svg>;
}
export function IconChevronDown(p: IconProps) {
  return <Svg {...p}><polyline points="6 9 12 15 18 9" /></Svg>;
}
export function IconChevronUp(p: IconProps) {
  return <Svg {...p}><polyline points="18 15 12 9 6 15" /></Svg>;
}
export function IconClose(p: IconProps) {
  return <Svg {...p}><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></Svg>;
}
export function IconMenu(p: IconProps) {
  return <Svg {...p}><line x1="4" y1="6" x2="20" y2="6" /><line x1="4" y1="12" x2="20" y2="12" /><line x1="4" y1="18" x2="20" y2="18" /></Svg>;
}
export function IconStar(p: IconProps) {
  return <Svg {...p}><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" /></Svg>;
}
export function IconInfinity(p: IconProps) {
  return <Svg {...p}><path d="M18.178 8c5.096 0 5.096 8 0 8-5.095 0-7.133-8-12.739-8-4.585 0-4.585 8 0 8 5.606 0 7.644-8 12.74-8z" /></Svg>;
}
export function IconTv(p: IconProps) {
  return <Svg {...p}><rect x="2" y="7" width="20" height="14" rx="2" /><polyline points="17 2 12 7 7 2" /></Svg>;
}
export function IconPalette(p: IconProps) {
  return <Svg {...p}><circle cx="13.5" cy="6.5" r=".5" fill="currentColor" /><circle cx="17.5" cy="10.5" r=".5" fill="currentColor" /><circle cx="8.5" cy="7.5" r=".5" fill="currentColor" /><circle cx="6.5" cy="12.5" r=".5" fill="currentColor" /><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z" /></Svg>;
}

/* ── Section-heading icons ────────────────────────────────────────────────
   The labels used to carry OS emoji (🔥 📻 🎧 ✨ …). Emoji render as a
   different picture on every device and cannot take the theme colour, so
   each one has a stroked SVG twin here. */
export function IconFlame(p: IconProps) {
  return <Svg {...p}><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5Z" /></Svg>;
}
export function IconCrown(p: IconProps) {
  return <Svg {...p}><path d="M11.6 3.3a.5.5 0 0 1 .9 0l2.9 5.6a1 1 0 0 0 1.5.3l4.3-3.7a.5.5 0 0 1 .8.5l-2.8 10.3a1 1 0 0 1-1 .7H5.8a1 1 0 0 1-1-.7L2 5.99a.5.5 0 0 1 .8-.5l4.3 3.7a1 1 0 0 0 1.5-.3Z" /><path d="M5 21h14" /></Svg>;
}
export function IconCoffee(p: IconProps) {
  return <Svg {...p}><path d="M6 2v2M10 2v2M14 2v2" /><path d="M17 8H4a1 1 0 0 0-1 1v7a5 5 0 0 0 5 5h4a5 5 0 0 0 5-5v-1h1a3 3 0 0 0 0-6h-1Z" /></Svg>;
}
export function IconCar(p: IconProps) {
  return <Svg {...p}><path d="M19 17h2a1 1 0 0 0 1-1v-3a2 2 0 0 0-1.5-1.9L16 10s-1.3-1.4-2.2-2.3a2.5 2.5 0 0 0-1.8-.7H6a2 2 0 0 0-1.8 1.1L2.8 11A2 2 0 0 0 2.6 12v4a1 1 0 0 0 1 1h2" /><circle cx="7" cy="17" r="2" /><circle cx="17" cy="17" r="2" /></Svg>;
}
export function IconDumbbell(p: IconProps) {
  return <Svg {...p}><path d="M6.5 6.5v11M17.5 6.5v11M3.5 9.5v5M20.5 9.5v5M6.5 12h11" /></Svg>;
}
export function IconParty(p: IconProps) {
  return <Svg {...p}><path d="M4.4 20.9 8.8 9.4l5.8 5.8L3.1 19.6a.7.7 0 0 1-1-1.1l2.3 2.4Z" /><path d="M13.5 3.5v1M18 6.5v1M15.5 11v1M20.5 11.5v1M12 2.5h1.5M20 15h1.5" /></Svg>;
}
export function IconHeart(p: IconProps) {
  return <Svg {...p}><path d="M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7Z" /></Svg>;
}
export function IconHands(p: IconProps) {
  return <Svg {...p}><path d="M18 11V6a2 2 0 0 0-4 0M14 10V4a2 2 0 0 0-4 0M10 10.5V6a2 2 0 0 0-4 0v9" /><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-1.8c-2.2 0-3.6-.7-4.9-2L4 16.5a2 2 0 0 1 2.8-2.8L9 16" /></Svg>;
}
export function IconLock(p: IconProps) {
  return <Svg {...p}><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></Svg>;
}
export function IconStethoscope(p: IconProps) {
  return <Svg {...p}><path d="M11 2v2M5 2v2" /><path d="M5 4H4a2 2 0 0 0-2 2v3a6 6 0 0 0 12 0V6a2 2 0 0 0-2-2h-1" /><path d="M8 15v1a6 6 0 0 0 12 0v-4" /><circle cx="20" cy="10" r="2" /></Svg>;
}
export function IconImage(p: IconProps) {
  return <Svg {...p}><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-4.4-4.4a2 2 0 0 0-2.8 0L4 21" /></Svg>;
}
export function IconSave(p: IconProps) {
  return <Svg {...p}><path d="M15.2 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8.8L15.2 3Z" /><path d="M17 21v-8H7v8M7 3v5h8" /></Svg>;
}
export function IconMedal(p: IconProps) {
  return <Svg {...p}><path d="M7.2 15 2.7 7.1a2 2 0 0 1 .1-2.2L4.4 2.8A2 2 0 0 1 6 2h12a2 2 0 0 1 1.6.8l1.6 2.1a2 2 0 0 1 .1 2.2L16.8 15" /><path d="M11 12 5.1 2.2M13 12l5.9-9.8M8 7h8" /><circle cx="12" cy="17" r="5" /></Svg>;
}
export function IconUsers(p: IconProps) {
  return <Svg {...p}><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8" /></Svg>;
}
export function IconMegaphone(p: IconProps) {
  return <Svg {...p}><path d="m3 11 18-5v12L3 14v-3Z" /><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6" /></Svg>;
}
export function IconRefresh(p: IconProps) {
  return <Svg {...p}><path d="M21 12a9 9 0 1 1-2.6-6.4" /><path d="M21 3v6h-6" /></Svg>;
}
export function IconBell(p: IconProps) {
  return <Svg {...p}><path d="M6 8a6 6 0 0 1 12 0c0 5 2 6 2 6H4s2-1 2-6" /><path d="M10.3 20a2 2 0 0 0 3.4 0" /></Svg>;
}
export function IconEdit(p: IconProps) {
  return <Svg {...p}><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></Svg>;
}
export function IconDots(p: IconProps) {
  return <Svg {...p}><circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none" /></Svg>;
}
export function IconMoon(p: IconProps) {
  return <Svg {...p}><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a7 7 0 1 0 10.5 10.5Z" /></Svg>;
}
/** Skip back 15s: the arc carries the direction, the numeral the distance. */
export function IconRewind15(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M4.6 8.2A9 9 0 1 1 3 14" />
      <path d="M3 4.2v4.4h4.4" />
      <text x="12" y="16.4" textAnchor="middle" fontSize="8.4" fontWeight="700" fill="currentColor" stroke="none">15</text>
    </Svg>
  );
}
export function IconForward15(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M19.4 8.2A9 9 0 1 0 21 14" />
      <path d="M21 4.2v4.4h-4.4" />
      <text x="12" y="16.4" textAnchor="middle" fontSize="8.4" fontWeight="700" fill="currentColor" stroke="none">15</text>
    </Svg>
  );
}
/** Repeat with a 「1」 inside the loop, so the mode reads without a tooltip. */
export function IconRepeatOne(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M17 3l2.5 2.5L17 8" />
      <path d="M19.5 5.5H8A4.5 4.5 0 0 0 3.5 10v1" />
      <path d="M7 21l-2.5-2.5L7 16" />
      <path d="M4.5 18.5H16a4.5 4.5 0 0 0 4.5-4.5v-1" />
      <text x="12" y="15.2" textAnchor="middle" fontSize="8.6" fontWeight="700" fill="currentColor" stroke="none">1</text>
    </Svg>
  );
}


/** Animated 3-bar equalizer indicator for the currently playing track. */
export function EqualizerBars({ active = true }: { active?: boolean }) {
  return (
    <span className={active ? 'jm-eq-bars jm-eq-active' : 'jm-eq-bars'} aria-hidden="true">
      <span className="jm-eq-bar" />
      <span className="jm-eq-bar" />
      <span className="jm-eq-bar" />
    </span>
  );
}

/* ── admin panel ─────────────────────────────────────────────────────────── */
export function IconActivity(p: IconProps) {
  return <Svg {...p}><path d="M3 12h4l2.5-7 5 14 2.5-7H21" /></Svg>;
}
export function IconGrid(p: IconProps) {
  return <Svg {...p}><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></Svg>;
}
export function IconLayers(p: IconProps) {
  return <Svg {...p}><path d="m12 3 9 5-9 5-9-5 9-5Z" /><path d="m3 13 9 5 9-5" /></Svg>;
}
export function IconChat(p: IconProps) {
  return <Svg {...p}><path d="M20 15a3 3 0 0 1-3 3H8l-4 3V6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3Z" /></Svg>;
}
export function IconClock(p: IconProps) {
  return <Svg {...p}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" /></Svg>;
}
export function IconCheck(p: IconProps) {
  return <Svg {...p}><path d="M20 6 9 17l-5-5" /></Svg>;
}
export function IconKey(p: IconProps) {
  return <Svg {...p}><circle cx="8" cy="15" r="4" /><path d="m11 12 8-8" /><path d="m16 7 3 3" /><path d="m14 9 2 2" /></Svg>;
}
export function IconWebhook(p: IconProps) {
  return <Svg {...p}><path d="M6 15a4 4 0 1 1 3.2-6.4" /><path d="M12 20a4 4 0 0 1-2.8-6.8" /><path d="M18 15a4 4 0 1 0-3.2-6.4" /><circle cx="12" cy="7" r="1.6" /><circle cx="6" cy="16" r="1.6" /><circle cx="18" cy="16" r="1.6" /></Svg>;
}
export function IconArchive(p: IconProps) {
  return <Svg {...p}><rect x="3" y="4" width="18" height="5" rx="1.5" /><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9" /><path d="M10 13h4" /></Svg>;
}
export function IconFile(p: IconProps) {
  return <Svg {...p}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" /><path d="M14 3v5h5" /><path d="M9 13h6M9 17h4" /></Svg>;
}
export function IconShield(p: IconProps) {
  return <Svg {...p}><path d="M12 3 5 6v5.5c0 4.3 2.9 7.7 7 9.5 4.1-1.8 7-5.2 7-9.5V6Z" /><path d="m9.5 12 1.8 1.8 3.4-3.6" /></Svg>;
}
export function IconPlus(p: IconProps) {
  return <Svg {...p}><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></Svg>;
}
export function IconExternal(p: IconProps) {
  return <Svg {...p}><path d="M14 3h7v7" /><path d="M10 14 21 3" /><path d="M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5" /></Svg>;
}
export function IconGrip(p: IconProps) {
  return (
    <Svg {...p}>
      <circle cx="9" cy="6" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="15" cy="6" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="9" cy="12" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="15" cy="12" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="9" cy="18" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="15" cy="18" r="1.2" fill="currentColor" stroke="none" />
    </Svg>
  );
}
