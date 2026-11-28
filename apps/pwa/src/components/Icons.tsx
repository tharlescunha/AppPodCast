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
