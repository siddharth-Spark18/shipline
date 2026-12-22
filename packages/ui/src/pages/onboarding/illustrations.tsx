import type { SVGProps } from 'react';

/**
 * The first-run flow's four illustrations: simple line drawings in code (no image files besides the app icon). They use the
 * theme's own colours (primary for the accents, muted and border for the rest), so they follow light and dark.
 */
const BASE: SVGProps<SVGSVGElement> = {
  viewBox: '0 0 200 160',
  width: 200,
  height: 160,
  role: 'img',
  fill: 'none',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  className: 'h-40 w-auto text-muted-foreground',
};

const LINE = 'stroke-border';
const ACCENT = 'stroke-primary';

/** Welcome: the app icon on a card, with a trail of dots and sparkles. */
export function WelcomeIllustration() {
  return (
    <svg {...BASE} aria-label="The Shipline app icon">
      <circle cx="100" cy="82" r="62" className="fill-muted stroke-none" />
      <path d="M22 128 C 50 104, 70 144, 100 126" className={LINE} strokeDasharray="2 7" />
      <path d="M178 38 v14 M171 45 h14" className={ACCENT} />
      <path d="M26 44 v9 M21.5 48.5 h9" className={ACCENT} />
      <circle cx="170" cy="118" r="3" className="fill-primary stroke-none" />
      <circle cx="34" cy="100" r="2.5" className="fill-primary stroke-none" />
      <rect x="56" y="38" width="88" height="88" rx="22" className="fill-card stroke-border" />
      <image href="/icon-512.png" x="64" y="46" width="72" height="72" />
    </svg>
  );
}

/** Get ready: a checklist with two ticked rows (Claude Code, git). */
export function ReadyIllustration() {
  return (
    <svg {...BASE} aria-label="A checklist">
      <circle cx="100" cy="82" r="62" className="fill-muted stroke-none" />
      <rect x="54" y="26" width="92" height="116" rx="12" className="fill-card stroke-border" />
      <rect x="82" y="20" width="36" height="14" rx="6" className="fill-card stroke-border" />
      <rect x="66" y="52" width="16" height="16" rx="5" className="stroke-primary" />
      <path d="M70 60 l3.5 3.5 L79 57" className={ACCENT} />
      <path d="M92 60 h40" className={LINE} />
      <rect x="66" y="82" width="16" height="16" rx="5" className="stroke-primary" />
      <path d="M70 90 l3.5 3.5 L79 87" className={ACCENT} />
      <path d="M92 90 h30" className={LINE} />
      <rect x="66" y="112" width="16" height="16" rx="5" className="stroke-border" />
      <path d="M92 120 h36" className={LINE} />
    </svg>
  );
}

/** Connect: two nodes (GitHub, Jira) joined to the app by a line. */
export function ConnectIllustration() {
  return (
    <svg {...BASE} aria-label="Connected accounts">
      <circle cx="100" cy="82" r="62" className="fill-muted stroke-none" />
      <path d="M62 52 L100 82 L62 112" className={LINE} strokeDasharray="3 6" />
      <path d="M100 82 H146" className={ACCENT} />
      <circle cx="100" cy="82" r="20" className="fill-card stroke-primary" />
      <path d="M92 82 h16 M100 74 v16" className={ACCENT} />
      <circle cx="56" cy="48" r="14" className="fill-card stroke-border" />
      <path d="M50 48 l4 4 l7 -8" className={LINE} />
      <circle cx="56" cy="116" r="14" className="fill-card stroke-border" />
      <path d="M50 116 h12 M56 110 v12" className={LINE} />
      <rect x="140" y="68" width="30" height="28" rx="8" className="fill-card stroke-border" />
      <path d="M148 82 h14" className={LINE} />
    </svg>
  );
}

/** Where to start: a folder, with a chat bubble beside it. */
export function FolderIllustration() {
  return (
    <svg {...BASE} aria-label="A folder and a chat">
      <circle cx="100" cy="82" r="62" className="fill-muted stroke-none" />
      <path
        d="M48 62 a8 8 0 0 1 8 -8 h22 l10 12 h46 a8 8 0 0 1 8 8 v42 a8 8 0 0 1 -8 8 H56 a8 8 0 0 1 -8 -8 z"
        className="fill-card stroke-border"
      />
      <path d="M48 80 h108" className={LINE} />
      <path
        d="M120 28 h40 a8 8 0 0 1 8 8 v18 a8 8 0 0 1 -8 8 h-22 l-10 9 v-9 h-8 a8 8 0 0 1 -8 -8 V36 a8 8 0 0 1 8 -8 z"
        className="fill-card stroke-primary"
      />
      <path d="M124 40 h32 M124 50 h20" className={ACCENT} />
    </svg>
  );
}
