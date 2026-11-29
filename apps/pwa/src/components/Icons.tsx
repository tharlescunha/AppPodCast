import type { SVGProps } from 'react';

function Svg(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="24"
      height="24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    />
  );
}

export const HomeIcon = () => (
  <Svg>
    <path d="M3 11.5 12 4l9 7.5" />
    <path d="M5.5 10v9.5h13V10" />
  </Svg>
);
export const LibraryIcon = () => (
  <Svg>
    <path d="M5 4v16M10 4v16" />
    <path d="m15 5.5 4.5 1-3.5 13.5-4.5-1z" />
  </Svg>
);
export const DownloadIcon = () => (
  <Svg>
    <path d="M12 4v11" />
    <path d="m7.5 11 4.5 4.5 4.5-4.5" />
    <path d="M5 20h14" />
  </Svg>
);
export const SettingsIcon = () => (
  <Svg>
    <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
    <circle cx="16" cy="7" r="2" />
    <circle cx="8" cy="17" r="2" />
  </Svg>
);
export const PlayIcon = () => (
  <Svg fill="currentColor" stroke="none">
    <path d="M8 5.2v13.6a.6.6 0 0 0 .92.5l10.6-6.8a.6.6 0 0 0 0-1L8.92 4.7a.6.6 0 0 0-.92.5z" />
  </Svg>
);
export const BackIcon = () => (
  <Svg>
    <path d="m15 5-7 7 7 7" />
  </Svg>
);
export const CheckIcon = () => (
  <Svg width="16" height="16" strokeWidth="2.6">
    <path d="m5 12.5 4.5 4.5L19 7.5" />
  </Svg>
);
export const SearchIcon = () => (
  <Svg width="20" height="20">
    <circle cx="11" cy="11" r="6.5" />
    <path d="m16 16 4 4" />
  </Svg>
);
export const ChevronIcon = () => (
  <Svg width="20" height="20">
    <path d="m9 5 7 7-7 7" />
  </Svg>
);

const filled = { fill: 'currentColor', stroke: 'none' } as const;

export const PauseIcon = () => (
  <Svg {...filled}>
    <rect x="6" y="4.5" width="4.2" height="15" rx="1.2" />
    <rect x="13.8" y="4.5" width="4.2" height="15" rx="1.2" />
  </Svg>
);
export const PrevIcon = () => (
  <Svg {...filled}>
    <rect x="5" y="5" width="2.6" height="14" rx="1" />
    <path d="M19 5.6v12.8a.5.5 0 0 1-.78.4L9.6 12.4a.5.5 0 0 1 0-.8l8.62-6.4a.5.5 0 0 1 .78.4z" />
  </Svg>
);
export const NextIcon = () => (
  <Svg {...filled}>
    <rect x="16.4" y="5" width="2.6" height="14" rx="1" />
    <path d="M5 5.6v12.8a.5.5 0 0 0 .78.4l8.62-6.4a.5.5 0 0 0 0-.8L5.78 5.2A.5.5 0 0 0 5 5.6z" />
  </Svg>
);
/** Volta 15 s (seta circular anti-horária + número). */
export const Back15Icon = () => (
  <Svg width="32" height="32" strokeWidth="1.8">
    <path d="M4.5 12a7.5 7.5 0 1 0 2.4-5.5" />
    <path d="M4.2 4v3.6h3.6" />
    <text x="12" y="15.6" fontSize="7.5" fontWeight="700" textAnchor="middle" fill="currentColor" stroke="none">
      15
    </text>
  </Svg>
);
/** Avança 15 s (seta circular horária + número). */
export const Fwd15Icon = () => (
  <Svg width="32" height="32" strokeWidth="1.8">
    <path d="M19.5 12a7.5 7.5 0 1 1-2.4-5.5" />
    <path d="M19.8 4v3.6h-3.6" />
    <text x="12" y="15.6" fontSize="7.5" fontWeight="700" textAnchor="middle" fill="currentColor" stroke="none">
      15
    </text>
  </Svg>
);
export const RepeatIcon = ({ one = false }: { one?: boolean }) => (
  <Svg>
    <path d="M4 11V9.5A3.5 3.5 0 0 1 7.5 6H19" />
    <path d="m16.5 3.5 2.5 2.5-2.5 2.5" />
    <path d="M20 13v1.5a3.5 3.5 0 0 1-3.5 3.5H5" />
    <path d="m7.5 15.5-2.5 2.5 2.5 2.5" />
    {one && (
      <text x="12" y="14.2" fontSize="7" fontWeight="800" textAnchor="middle" fill="currentColor" stroke="none">
        1
      </text>
    )}
  </Svg>
);
export const MoonIcon = () => (
  <Svg>
    <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
  </Svg>
);
export const TextIcon = () => (
  <Svg>
    <path d="M5 4.5h14v15H5z" />
    <path d="M8.5 9h7M8.5 12.5h7M8.5 16h4" />
  </Svg>
);
export const ChevronDownIcon = () => (
  <Svg>
    <path d="m5 9 7 7 7-7" />
  </Svg>
);
export const CloseIcon = () => (
  <Svg>
    <path d="M6 6l12 12M18 6 6 18" />
  </Svg>
);
export const TrashIcon = () => (
  <Svg>
    <path d="M4.5 7h15M10 7V4.5h4V7" />
    <path d="M6.5 7l.8 12.5h9.4L17.5 7" />
  </Svg>
);
export const MoreIcon = () => (
  <Svg fill="currentColor" stroke="none">
    <circle cx="12" cy="5.5" r="1.8" />
    <circle cx="12" cy="12" r="1.8" />
    <circle cx="12" cy="18.5" r="1.8" />
  </Svg>
);
export const RefreshIcon = () => (
  <Svg>
    <path d="M20 12a8 8 0 1 1-2.6-5.9" />
    <path d="M20 4.5v4.6h-4.6" />
  </Svg>
);

/** Coração: contorno (não favorito) ou preenchido (favorito). */
export const HeartIcon = ({ filled }: { filled: boolean }) => (
  <Svg fill={filled ? 'currentColor' : 'none'}>
    <path d="M12 20.2 4.6 13a4.7 4.7 0 0 1 6.6-6.7l.8.8.8-.8a4.7 4.7 0 0 1 6.6 6.7z" />
  </Svg>
);
