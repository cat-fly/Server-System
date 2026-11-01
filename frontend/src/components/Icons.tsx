interface IconProps {
  size?: number;
}

const base = (size: number) => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.7,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
});

export const IconDashboard = ({ size = 17 }: IconProps) => (
  <svg {...base(size)}>
    <rect x="3" y="3" width="7" height="9" rx="1.5" />
    <rect x="14" y="3" width="7" height="5" rx="1.5" />
    <rect x="14" y="12" width="7" height="9" rx="1.5" />
    <rect x="3" y="16" width="7" height="5" rx="1.5" />
  </svg>
);

export const IconGpu = ({ size = 17 }: IconProps) => (
  <svg {...base(size)}>
    <rect x="2" y="6" width="20" height="12" rx="2" />
    <circle cx="9" cy="12" r="3.2" />
    <path d="M16 10h3M16 14h3M6 18v2M18 18v2" />
  </svg>
);

export const IconTerminal = ({ size = 17 }: IconProps) => (
  <svg {...base(size)}>
    <rect x="2.5" y="4" width="19" height="16" rx="2" />
    <path d="m6.5 9 3 3-3 3M12.5 15h5" />
  </svg>
);

export const IconProcess = ({ size = 17 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M4 6h16M4 12h16M4 18h10" />
    <circle cx="19" cy="18" r="2.2" />
  </svg>
);

export const IconAlert = ({ size = 17 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M10.3 3.6 1.9 18a2 2 0 0 0 1.7 3h16.8a2 2 0 0 0 1.7-3L13.7 3.6a2 2 0 0 0-3.4 0Z" />
    <path d="M12 9v4M12 17h.01" />
  </svg>
);

export const IconStop = ({ size = 15 }: IconProps) => (
  <svg {...base(size)}>
    <circle cx="12" cy="12" r="9" />
    <rect x="9" y="9" width="6" height="6" rx="1" fill="currentColor" stroke="none" />
  </svg>
);

export const IconRefresh = ({ size = 15 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M21 12a9 9 0 1 1-2.6-6.4" />
    <path d="M21 3v6h-6" />
  </svg>
);

export const IconPlus = ({ size = 15 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);

export const IconClose = ({ size = 15 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M18 6 6 18M6 6l12 12" />
  </svg>
);

export const IconLogout = ({ size = 15 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
  </svg>
);

export const IconEye = ({ size = 17 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M2.2 12S5.5 5.8 12 5.8 21.8 12 21.8 12 18.5 18.2 12 18.2 2.2 12 2.2 12Z" />
    <circle cx="12" cy="12" r="3.1" />
  </svg>
);

export const IconEyeOff = ({ size = 17 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M3 3l18 18" />
    <path d="M10.6 6.1A9.8 9.8 0 0 1 12 6c6.5 0 9.8 6 9.8 6a17 17 0 0 1-3.4 4.1M6.2 6.7A17.6 17.6 0 0 0 2.2 12S5.5 18 12 18a9.5 9.5 0 0 0 4-.9" />
    <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
  </svg>
);

export const IconLock = ({ size = 17 }: IconProps) => (
  <svg {...base(size)}>
    <rect x="4" y="10" width="16" height="11" rx="2" />
    <path d="M8 10V7a4 4 0 0 1 8 0v3" />
  </svg>
);

export const IconServer = ({ size = 17 }: IconProps) => (
  <svg {...base(size)}>
    <rect x="3" y="4" width="18" height="6" rx="1.6" />
    <rect x="3" y="14" width="18" height="6" rx="1.6" />
    <path d="M7 7h.01M7 17h.01" />
  </svg>
);

export const IconSearch = ({ size = 15 }: IconProps) => (
  <svg {...base(size)}>
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </svg>
);

export const IconUser = ({ size = 17 }: IconProps) => (
  <svg {...base(size)}>
    <circle cx="12" cy="8" r="3.6" />
    <path d="M4.5 20c.9-3.6 3.9-5.6 7.5-5.6s6.6 2 7.5 5.6" />
  </svg>
);

export const IconUsers = ({ size = 17 }: IconProps) => (
  <svg {...base(size)}>
    <circle cx="9" cy="8" r="3.2" />
    <path d="M2.8 19.5c.7-3.1 3.2-4.9 6.2-4.9s5.5 1.8 6.2 4.9" />
    <path d="M16 5.4a3.2 3.2 0 0 1 0 6.1M17.6 14.8c2 .5 3.4 2.1 3.9 4.4" />
  </svg>
);

export const IconShield = ({ size = 17 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M12 2.8 20 6v6.2c0 4.6-3.2 7.7-8 9-4.8-1.3-8-4.4-8-9V6l8-3.2Z" />
    <path d="m9 12 2.2 2.2L15.5 10" />
  </svg>
);

export const IconSettings = ({ size = 17 }: IconProps) => (
  <svg {...base(size)}>
    <circle cx="12" cy="12" r="3.1" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 0 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 0 1-4 0v-.2a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 0 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 0 1 0-4h.2a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 0 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.2a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 0 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 0 1 0 4h-.2a1.7 1.7 0 0 0-1.5 1Z" />
  </svg>
);

export const IconCalendar = ({ size = 17 }: IconProps) => (
  <svg {...base(size)}>
    <rect x="3" y="5" width="18" height="16" rx="2" />
    <path d="M8 3v4M16 3v4M3 10h18" />
  </svg>
);

export const IconCheck = ({ size = 15 }: IconProps) => (
  <svg {...base(size)}>
    <path d="m5 12.5 4.5 4.5L19 6.5" />
  </svg>
);

export const IconKey = ({ size = 17 }: IconProps) => (
  <svg {...base(size)}>
    <circle cx="8" cy="15" r="4" />
    <path d="m11 12 8-8M16 4l4 4M14 6l3 3" />
  </svg>
);

export const IconRocket = ({ size = 17 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M12 3s4 2.2 4 7.2c0 2.1-.9 4.2-2.4 5.8L12 18l-1.6-2c-1.5-1.6-2.4-3.7-2.4-5.8C8 5.2 12 3 12 3Z" />
    <circle cx="12" cy="9.5" r="1.6" />
    <path d="M7.5 15.5 5 18l3 .4M16.5 15.5 19 18l-3 .4" />
  </svg>
);

export const IconGantt = ({ size = 17 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M4 5h9M4 10h13M4 15h6M4 20h11" />
    <path d="M2.5 3v18" />
  </svg>
);

export const IconSliders = ({ size = 17 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M4 6h6M14 6h6M4 12h10M18 12h2M4 18h2M10 18h10" />
    <circle cx="12" cy="6" r="2" />
    <circle cx="16" cy="12" r="2" />
    <circle cx="8" cy="18" r="2" />
  </svg>
);

export const IconChevronLeft = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="m15 6-6 6 6 6" />
  </svg>
);

export const IconChevronRight = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="m9 6 6 6-6 6" />
  </svg>
);

export const IconChevronDown = ({ size = 14 }: IconProps) => (
  <svg {...base(size)}>
    <path d="m6 9 6 6 6-6" />
  </svg>
);
