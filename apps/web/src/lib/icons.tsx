/**
 * Glyphs, drawn rather than illustrated.
 *
 * 1px strokes on a 16-unit grid, no fills, square joins — the vocabulary of a
 * drafting pen (§8). They inherit `currentColor` so a row's state colours them.
 */

import type { SVGProps } from 'react';

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Glyph({ size = 16, children, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1"
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

export const IconFolder = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M1.5 3.5h4l1.5 2h7.5v8h-13z" />
  </Glyph>
);

export const IconFile = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M3.5 1.5h6l3 3v10h-9z" />
    <path d="M9.5 1.5v3h3" />
  </Glyph>
);

export const IconImage = (props: IconProps) => (
  <Glyph {...props}>
    <rect x="1.5" y="3.5" width="13" height="10" />
    <path d="M1.5 11 5 8l3 2.5L11 6l3.5 4" />
    <circle cx="5.5" cy="6.5" r="1" />
  </Glyph>
);

export const IconVideo = (props: IconProps) => (
  <Glyph {...props}>
    <rect x="1.5" y="3.5" width="9" height="9" />
    <path d="M10.5 8l4-2.5v7L10.5 10z" />
  </Glyph>
);

export const IconAudio = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M6.5 10.5V3l6-1.5v7" />
    <circle cx="4.5" cy="11" r="2" />
    <circle cx="10.5" cy="9.5" r="2" />
  </Glyph>
);

export const IconArchive = (props: IconProps) => (
  <Glyph {...props}>
    <rect x="2.5" y="2.5" width="11" height="11" />
    <path d="M2.5 6h11M7 2.5v3M9 6v3M7 9h2v2H7z" />
  </Glyph>
);

export const IconCode = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5M9.5 3l-3 10" />
  </Glyph>
);

export const IconText = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M3.5 1.5h6l3 3v10h-9z" />
    <path d="M5.5 6.5h5M5.5 9h5M5.5 11.5h3" />
  </Glyph>
);

export const IconPdf = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M3.5 1.5h6l3 3v10h-9z" />
    <path d="M5.5 8.5h1.5a1 1 0 0 0 0-2H5.5v5M9 11.5h1.5" />
  </Glyph>
);

export const IconLink = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M6.5 9.5 9.5 6.5" />
    <path d="M8 4.5 9.5 3a2.5 2.5 0 0 1 3.5 3.5L11.5 8" />
    <path d="M8 11.5 6.5 13A2.5 2.5 0 0 1 3 9.5L4.5 8" />
  </Glyph>
);

export const IconChevron = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M6 3.5 10.5 8 6 12.5" />
  </Glyph>
);

export const IconArrowRight = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M2.5 8h11M10 4.5 13.5 8 10 11.5" />
  </Glyph>
);

export const IconUp = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M8 13.5v-11M3.5 7 8 2.5 12.5 7" />
  </Glyph>
);

export const IconBack = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M13.5 8h-11M7 3.5 2.5 8 7 12.5" />
  </Glyph>
);

export const IconForward = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M2.5 8h11M9 3.5 13.5 8 9 12.5" />
  </Glyph>
);

export const IconSearch = (props: IconProps) => (
  <Glyph {...props}>
    <circle cx="7" cy="7" r="4.5" />
    <path d="M10.5 10.5 14 14" />
  </Glyph>
);

export const IconList = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M2.5 4h11M2.5 8h11M2.5 12h11" />
  </Glyph>
);

export const IconGrid = (props: IconProps) => (
  <Glyph {...props}>
    <rect x="2.5" y="2.5" width="4.5" height="4.5" />
    <rect x="9" y="2.5" width="4.5" height="4.5" />
    <rect x="2.5" y="9" width="4.5" height="4.5" />
    <rect x="9" y="9" width="4.5" height="4.5" />
  </Glyph>
);

export const IconGallery = (props: IconProps) => (
  <Glyph {...props}>
    <rect x="2.5" y="3.5" width="11" height="9" />
    <path d="M2.5 10 6 7l3 2.5 2-1.5 2.5 2" />
  </Glyph>
);

export const IconTrash = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M2.5 4h11M6 4V2.5h4V4M4 4l.8 10h6.4L12 4M6.5 6.5v5M9.5 6.5v5" />
  </Glyph>
);

export const IconClock = (props: IconProps) => (
  <Glyph {...props}>
    <circle cx="8" cy="8" r="6" />
    <path d="M8 4.5V8l2.5 1.5" />
  </Glyph>
);

export const IconStar = (props: IconProps) => (
  <Glyph {...props}>
    <path d="m8 2 1.8 4 4.2.4-3.2 2.8 1 4.2L8 11.2 4.2 13.4l1-4.2L2 6.4 6.2 6z" />
  </Glyph>
);

export const IconDevice = (props: IconProps) => (
  <Glyph {...props}>
    <rect x="5.5" y="1.5" width="7" height="13" rx="1" />
    <path d="M7.5 12.5h3" />
  </Glyph>
);

export const IconUpload = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M8 11V2.5M4.5 6 8 2.5 11.5 6" />
    <path d="M2.5 10.5v3h11v-3" />
  </Glyph>
);

export const IconDownload = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M8 2.5V11M4.5 7.5 8 11l3.5-3.5" />
    <path d="M2.5 10.5v3h11v-3" />
  </Glyph>
);

export const IconCopy = (props: IconProps) => (
  <Glyph {...props}>
    <rect x="5.5" y="5.5" width="8" height="8" />
    <path d="M10.5 5.5v-3h-8v8h3" />
  </Glyph>
);

export const IconCut = (props: IconProps) => (
  <Glyph {...props}>
    <circle cx="4" cy="12" r="2" />
    <circle cx="12" cy="12" r="2" />
    <path d="M5.5 10.5 12 2M10.5 10.5 4 2" />
  </Glyph>
);

export const IconClose = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
  </Glyph>
);

export const IconPause = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M6 3v10M10 3v10" />
  </Glyph>
);

export const IconPlay = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M5 3l7 5-7 5z" />
  </Glyph>
);

export const IconPlus = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M8 3v10M3 8h10" />
  </Glyph>
);

export const IconInfo = (props: IconProps) => (
  <Glyph {...props}>
    <circle cx="8" cy="8" r="6" />
    <path d="M8 7.5v4M8 5v.5" />
  </Glyph>
);

export const IconTheme = (props: IconProps) => (
  <Glyph {...props}>
    <circle cx="8" cy="8" r="5" />
    <path d="M8 3v10" />
    <path d="M8 3a5 5 0 0 1 0 10z" fill="currentColor" stroke="none" />
  </Glyph>
);

/** Two folders kept in step — the sync pair. */
export const IconSync = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M2.5 6.5a5.5 5.5 0 0 1 9.4-3.4" />
    <path d="M13.5 9.5a5.5 5.5 0 0 1-9.4 3.4" />
    <path d="M12.5 1.5v3h-3M3.5 14.5v-3h3" />
  </Glyph>
);

/** Sliders rather than a cog: this panel is preferences, not machinery. */
export const IconSettings = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
    <circle cx="6" cy="4.5" r="1.5" fill="var(--panel-raised)" />
    <circle cx="10.5" cy="8" r="1.5" fill="var(--panel-raised)" />
    <circle cx="5" cy="11.5" r="1.5" fill="var(--panel-raised)" />
  </Glyph>
);

/** A display: the remote desktop. */
export const IconScreen = (props: IconProps) => (
  <Glyph {...props}>
    <rect x="1.5" y="2.5" width="13" height="9" rx="1" />
    <path d="M5.5 14.5h5M8 11.5v3" />
  </Glyph>
);

export const IconMenu = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M2.5 4h11M2.5 8h11M2.5 12h11" />
  </Glyph>
);

/** Operation glyph for a transfer strip (§7). */
export function StripGlyph({ kind }: { kind: string }) {
  switch (kind) {
    case 'upload':
      return <IconUpload />;
    case 'copy':
    case 'duplicate':
      return <IconCopy />;
    case 'move':
    case 'move_pairs':
      return <IconArrowRight />;
    case 'delete':
    case 'trash_empty':
      return <IconTrash />;
    case 'restore':
      return <IconUp />;
    case 'compress':
    case 'extract':
      return <IconArchive />;
    case 'checksum':
      return <IconCode />;
    default:
      return <IconFile />;
  }
}

/** Icon for a listing entry, by kind. */
export function EntryGlyph({ kind, isDir }: { kind: string; isDir: boolean }) {
  if (isDir) return <IconFolder className="entry-icon" />;
  switch (kind) {
    case 'image':
      return <IconImage className="entry-icon" />;
    case 'video':
      return <IconVideo className="entry-icon" />;
    case 'audio':
      return <IconAudio className="entry-icon" />;
    case 'archive':
      return <IconArchive className="entry-icon" />;
    case 'code':
      return <IconCode className="entry-icon" />;
    case 'text':
      return <IconText className="entry-icon" />;
    case 'pdf':
      return <IconPdf className="entry-icon" />;
    default:
      return <IconFile className="entry-icon" />;
  }
}
