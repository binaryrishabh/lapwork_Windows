import React from 'react';

export interface IconProps {
  size?: number;
  className?: string;
  style?: React.CSSProperties;
}

const baseProps = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

export const IconClock: React.FC<IconProps> = ({ size = 18, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <circle cx="12" cy="12" r="9" />
    <polyline points="12 7 12 12 15.5 14" />
  </svg>
);

export const IconHistory: React.FC<IconProps> = ({ size = 18, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
    <path d="M3 3v5h5" />
    <path d="M12 7v5l3 2" />
  </svg>
);

export const IconBarChart: React.FC<IconProps> = ({ size = 18, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <line x1="18" y1="20" x2="18" y2="10" />
    <line x1="12" y1="20" x2="12" y2="4" />
    <line x1="6" y1="20" x2="6" y2="14" />
  </svg>
);

export const IconSettings: React.FC<IconProps> = ({ size = 18, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </svg>
);

export const IconPlay: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <polygon points="6 4 20 12 6 20 6 4" fill="currentColor" stroke="none" />
  </svg>
);

export const IconPause: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <rect x="6" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none" />
    <rect x="14" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none" />
  </svg>
);

export const IconSave: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
    <polyline points="17 21 17 13 7 13 7 21" />
    <polyline points="7 3 7 8 15 8" />
  </svg>
);

export const IconSkipForward: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <polygon points="5 4 15 12 5 20 5 4" />
    <line x1="19" y1="5" x2="19" y2="19" />
  </svg>
);

export const IconTrash: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <polyline points="3 6 5 6 21 6" />
    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
  </svg>
);

export const IconEdit: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
    <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
  </svg>
);

export const IconMinus: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <line x1="5" y1="12" x2="19" y2="12" />
  </svg>
);

export const IconPlus: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <line x1="12" y1="5" x2="12" y2="19" />
    <line x1="5" y1="12" x2="19" y2="12" />
  </svg>
);

export const IconX: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <line x1="18" y1="6" x2="6" y2="18" />
    <line x1="6" y1="6" x2="18" y2="18" />
  </svg>
);

export const IconCheck: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

export const IconAlert: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
    <line x1="12" y1="9" x2="12" y2="13" />
    <line x1="12" y1="17" x2="12.01" y2="17" />
  </svg>
);

export const IconInfo: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <circle cx="12" cy="12" r="10" />
    <line x1="12" y1="16" x2="12" y2="12" />
    <line x1="12" y1="8" x2="12.01" y2="8" />
  </svg>
);

export const IconSun: React.FC<IconProps> = ({ size = 18, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2" />
    <path d="M12 20v2" />
    <path d="m4.93 4.93 1.41 1.41" />
    <path d="m17.66 17.66 1.41 1.41" />
    <path d="M2 12h2" />
    <path d="M20 12h2" />
    <path d="m6.34 17.66-1.41 1.41" />
    <path d="m19.07 4.93-1.41 1.41" />
  </svg>
);

export const IconMoon: React.FC<IconProps> = ({ size = 18, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
  </svg>
);

export const IconMic: React.FC<IconProps> = ({ size = 15, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
    <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
    <line x1="12" y1="19" x2="12" y2="22" />
  </svg>
);

export const IconDatabase: React.FC<IconProps> = ({ size = 15, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <ellipse cx="12" cy="5" rx="9" ry="3" />
    <path d="M3 5v14a9 3 0 0 0 18 0V5" />
    <path d="M3 12a9 3 0 0 0 18 0" />
  </svg>
);

export const IconFlame: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z" />
  </svg>
);

export const IconTarget: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <circle cx="12" cy="12" r="10" />
    <circle cx="12" cy="12" r="6" />
    <circle cx="12" cy="12" r="2" />
  </svg>
);

export const IconSearch: React.FC<IconProps> = ({ size = 15, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <circle cx="11" cy="11" r="8" />
    <line x1="21" y1="21" x2="16.65" y2="16.65" />
  </svg>
);

export const IconCalendar: React.FC<IconProps> = ({ size = 15, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <rect x="3" y="4" width="18" height="18" rx="2" />
    <line x1="16" y1="2" x2="16" y2="6" />
    <line x1="8" y1="2" x2="8" y2="6" />
    <line x1="3" y1="10" x2="21" y2="10" />
  </svg>
);

export const IconChevronDown: React.FC<IconProps> = ({ size = 15, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <polyline points="6 9 12 15 18 9" />
  </svg>
);

export const IconChevronLeft: React.FC<IconProps> = ({ size = 15, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <polyline points="15 18 9 12 15 6" />
  </svg>
);

export const IconChevronRight: React.FC<IconProps> = ({ size = 15, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <polyline points="9 18 15 12 9 6" />
  </svg>
);

export const IconMaximize: React.FC<IconProps> = ({ size = 14, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <polyline points="15 3 21 3 21 9" />
    <polyline points="9 21 3 21 3 15" />
    <line x1="21" y1="3" x2="14" y2="10" />
    <line x1="3" y1="21" x2="10" y2="14" />
  </svg>
);

export const IconFileText: React.FC<IconProps> = ({ size = 15, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <polyline points="14 2 14 8 20 8" />
    <line x1="16" y1="13" x2="8" y2="13" />
    <line x1="16" y1="17" x2="8" y2="17" />
  </svg>
);

export const IconBookOpen: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
    <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
  </svg>
);

export const IconDownload: React.FC<IconProps> = ({ size = 15, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="7 10 12 15 17 10" />
    <line x1="12" y1="15" x2="12" y2="3" />
  </svg>
);

export const IconMinimize: React.FC<IconProps> = ({ size = 14, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <polyline points="4 14 10 14 10 20" />
    <polyline points="20 10 14 10 14 4" />
    <line x1="14" y1="10" x2="21" y2="3" />
    <line x1="3" y1="21" x2="10" y2="14" />
  </svg>
);

export const IconTag: React.FC<IconProps> = ({ size = 14, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z" />
    <circle cx="7.5" cy="7.5" r=".5" fill="currentColor" />
  </svg>
);

export const IconVideo: React.FC<IconProps> = ({ size = 14, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <rect x="2" y="6" width="14" height="12" rx="2" />
    <path d="m16 10 6-3v10l-6-3z" />
  </svg>
);

export const IconPictureInPicture: React.FC<IconProps> = ({ size = 14, className, style }) => (
  <svg width={size} height={size} {...baseProps} className={className} style={style}>
    <rect x="2" y="4" width="20" height="16" rx="2" />
    <rect x="11" y="11" width="8" height="6" rx="1" fill="currentColor" stroke="none" />
  </svg>
);
