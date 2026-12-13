/**
 * The header's line icons, drawn once. The live header and its loading
 * placeholder (`SiteHeader`) both use these, so a placeholder can never be a
 * pixel off from the icon that replaces it.
 */
const SVG = {
  width: 20,
  height: 20,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
} as const;

export function MenuIcon() {
  return (
    <svg {...SVG}>
      <line x1="3" y1="12" x2="21" y2="12" />
      <line x1="3" y1="6" x2="21" y2="6" />
      <line x1="3" y1="18" x2="21" y2="18" />
    </svg>
  );
}

export function SearchIcon({ size = 20 }: { size?: number }) {
  return (
    <svg {...SVG} width={size} height={size}>
      <circle cx="11" cy="11" r="8" />
      <line x1="21" y1="21" x2="16.65" y2="16.65" />
    </svg>
  );
}

/**
 * Beskeder's picture, wherever a chat is meant: the header, the group's chat,
 * "Send besked" on a profile, the inbox's empty view (Lucide `messages-circle`,
 * v1.56.0, ISC). An action that SENDS something — a post as a message, the
 * composer's button — keeps its paper plane.
 */
export function MessagesIcon({
  size = 20,
  strokeWidth = 2,
  className,
}: {
  size?: number;
  strokeWidth?: number;
  className?: string;
}) {
  return (
    <svg {...SVG} width={size} height={size} strokeWidth={strokeWidth} className={className}>
      <path d="M19.95 10.05a7 7 0 011.412 7.872 1 1 0 00-.058.787l.675 2.089a1 1 0 01-1.236 1.168l-2.155-.631a1 1 0 00-.745.06 7 7 0 01-7.793-1.445" />
      <path d="M2.696 12.708a1 1 0 00-.058-.785 7 7 0 113.518 3.473 1 1 0 00-.744-.061l-2.155.63a1 1 0 01-1.236-1.167z" />
    </svg>
  );
}

/** Del's picture: a post's Del (stroke 1.5) and the group card's invitation link. */
export function ShareIcon({ strokeWidth = 2 }: { strokeWidth?: number }) {
  return (
    <svg {...SVG} width={18} height={18} strokeWidth={strokeWidth}>
      {/* Three circles joined by two lines — the one share icon, on posts, events and a group. */}
      <circle cx="18" cy="5" r="3" />
      <circle cx="6" cy="12" r="3" />
      <circle cx="18" cy="19" r="3" />
      <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
      <line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
    </svg>
  );
}

/**
 * FEEDBACK'S ICON, EVERY DOOR TO IT: a light bulb, its glass narrowing like a
 * drop onto a square foot, with a glint inside, drawn to fill the box so it
 * stands as large as the bell beside it. The pencil in a square it replaced
 * already meant Redigér and Ny besked. Native draws the same paths
 * (`FeedbackIcon`, mobile/src/ui/icons.tsx).
 */
/** Ofte stillede spørgsmål (`/om/greatest-feedback`): Lucide's circle-help, in the bulb's menu and on the page. */
export const FAQ_GLYPH = (
  <>
    <circle cx="12" cy="12" r="10" />
    <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
    <path d="M12 17h.01" />
  </>
);

export const FEEDBACK_GLYPH = (
  <>
    <path d="M9 16c0-2.4-4.5-3.8-4.5-7a7.5 7.5 0 0 1 15 0c0 3.2-4.5 4.6-4.5 7" />
    <path d="M12 4.5a4 4 0 0 1 4 4" />
    <path d="M9 16h6v4.5a1.5 1.5 0 0 1-1.5 1.5h-3A1.5 1.5 0 0 1 9 20.5z" />
    <path d="M9 19h6" />
  </>
);

/** A group, as its member count and the event's attendees draw it (Feather's users): also the login's "what you can do". */
export const GROUP_GLYPH = (
  <>
    <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
    <path d="M16 3.13a4 4 0 0 1 0 7.75" />
  </>
);

/** Giv feedback in the header, at the header icons' size. */
export function BulbIcon() {
  return <svg {...SVG}>{FEEDBACK_GLYPH}</svg>;
}

export function BellIcon() {
  return (
    <svg {...SVG}>
      <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
    </svg>
  );
}

/** A person-plus: "Inviter til Theta" in the avatar menu and on your own profile (OSO-1015). */
export const INVITE_PATHS = (
  <>
    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <path d="M19 8v6" />
    <path d="M22 11h-6" />
  </>
);

/** Lucide's book-user, an address book: Kontakter in the avatar menu and on your own profile (OSO-2340). */
export const CONTACTS_PATHS = (
  <>
    <path d="M15 13a3 3 0 1 0-6 0" />
    <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20" />
    <circle cx="12" cy="8" r="2" />
  </>
);

export function ContactsIcon({ size = 20 }: { size?: number }) {
  return (
    <svg {...SVG} width={size} height={size}>
      {CONTACTS_PATHS}
    </svg>
  );
}

/** The shield: Admin, in the avatar menu and on your own profile on a phone (OSO-1014). */
export const ADMIN_PATH = <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />;

/** Gemte opslag: a bookmark, in the account menu and on your own profile. */
export const BOOKMARK_PATH = <path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z" />;

export function BookmarkIcon({ size = 20 }: { size?: number }) {
  return <svg {...SVG} width={size} height={size}>{BOOKMARK_PATH}</svg>;
}

export function AdminIcon({ size = 20 }: { size?: number }) {
  return <svg {...SVG} width={size} height={size}>{ADMIN_PATH}</svg>;
}

export function InviteIcon({ size = 20 }: { size?: number }) {
  return (
    <svg {...SVG} width={size} height={size}>
      {INVITE_PATHS}
    </svg>
  );
}
