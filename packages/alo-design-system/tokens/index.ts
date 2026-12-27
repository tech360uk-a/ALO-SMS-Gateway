/**
 * ALO Labs Universal Brand Identity & Design System — Typed Tokens
 * Tagline: Intelligence. Engineered.
 * Official Website: https://alolabs.net | Primary Platform Domain: https://ai.alolabs.net
 */

export type AloThemeMode = 'light' | 'dark';

export interface AloSemanticPalette {
  primary: string;
  primaryHover: string;
  onPrimary: string;
  secondary: string;
  onSecondary: string;
  accent: string;
  accentBrand: string;
  onAccent: string;
  background: string;
  surface: string;
  surfaceElevated: string;
  text: string;
  textBody: string;
  textMuted: string;
  border: string;
  borderStrong: string;
  success: string;
  successBg: string;
  successBorder: string;
  warning: string;
  warningBg: string;
  warningBorder: string;
  error: string;
  onError: string;
  errorBg: string;
  errorBorder: string;
  info: string;
  infoBg: string;
  infoBorder: string;
  focus: string;
}

export const ALO_BRAND_COLORS = {
  orange: '#F4510B',
  orangeHover: '#D94406',
  orangeAccessibleLight: '#C23D05',
  orangeAccessibleDark: '#FF7A3D',
  blue: '#1454B8',
  blueHover: '#0F4191',
  blueAccessibleDark: '#5B9BFF',
  navy: '#101D50',
  navyDeep: '#0B1020',
  white: '#FFFFFF',
  bgLight: '#F6F8FC',
  bgDark: '#0B1020',
  borderLight: '#E2E8F0',
  mutedText: '#64748B',
  mutedTextAccessibleLight: '#475569',
  mutedTextDark: '#94A3B8',
} as const;

export const ALO_THEMES: Record<AloThemeMode, AloSemanticPalette> = {
  light: {
    primary: '#1454B8',
    primaryHover: '#0F4191',
    onPrimary: '#FFFFFF',
    secondary: '#101D50',
    onSecondary: '#FFFFFF',
    accent: '#C23D05',
    accentBrand: '#F4510B',
    onAccent: '#FFFFFF',
    background: '#F6F8FC',
    surface: '#FFFFFF',
    surfaceElevated: '#EEF2F9',
    text: '#101D50',
    textBody: '#1E293B',
    textMuted: '#475569',
    border: '#E2E8F0',
    borderStrong: '#CBD5E1',
    success: '#047857',
    successBg: '#ECFDF5',
    successBorder: '#A7F3D0',
    warning: '#B45309',
    warningBg: '#FFFBEB',
    warningBorder: '#FCD34D',
    error: '#B91C1C',
    onError: '#FFFFFF',
    errorBg: '#FEF2F2',
    errorBorder: '#FCA5A5',
    info: '#1454B8',
    infoBg: '#EFF6FF',
    infoBorder: '#BFDBFE',
    focus: '#1454B8',
  },
  dark: {
    primary: '#5B9BFF',
    primaryHover: '#7EB1FF',
    onPrimary: '#0B1020',
    secondary: '#1A2B66',
    onSecondary: '#FFFFFF',
    accent: '#FF7A3D',
    accentBrand: '#F4510B',
    onAccent: '#0B1020',
    background: '#0B1020',
    surface: '#111A33',
    surfaceElevated: '#182447',
    text: '#F8FAFC',
    textBody: '#E2E8F0',
    textMuted: '#94A3B8',
    border: '#223057',
    borderStrong: '#33477D',
    success: '#34D399',
    successBg: 'rgba(16, 185, 129, 0.14)',
    successBorder: 'rgba(52, 211, 153, 0.40)',
    warning: '#FBBF24',
    warningBg: 'rgba(245, 158, 11, 0.14)',
    warningBorder: 'rgba(251, 191, 36, 0.40)',
    error: '#F87171',
    onError: '#0B1020',
    errorBg: 'rgba(239, 68, 68, 0.14)',
    errorBorder: 'rgba(248, 113, 113, 0.45)',
    info: '#60A5FA',
    infoBg: 'rgba(20, 84, 184, 0.22)',
    infoBorder: 'rgba(96, 165, 250, 0.45)',
    focus: '#5B9BFF',
  },
};

export const ALO_SPACING = {
  unit: 8,
  0: '0px',
  0.5: '4px',
  1: '8px',
  2: '16px',
  3: '24px',
  4: '32px',
  5: '40px',
  6: '48px',
  8: '64px',
  10: '80px',
} as const;

export const ALO_RADIUS = {
  sm: '6px',
  md: '8px',
  lg: '12px',
  xl: '16px',
  pill: '9999px',
} as const;

export type AloProductId =
  | 'alo-labs-web'
  | 'alo-ai'
  | 'alo-gateway'
  | 'alo-control-center'
  | 'alo-agentos'
  | 'alo-developer-platform'
  | 'urece'
  | 'rea'
  | 'rvm'
  | 'digital-human'
  | 'alo-voice'
  | 'alo-image-studio';

export interface AloProductIdentity {
  id: AloProductId;
  name: string;
  shortLabel: string;
  domain?: string;
  accentRole: 'primary' | 'accent' | 'secondary';
  iconName: string;
  description: string;
}

export const ALO_PRODUCTS: Record<AloProductId, AloProductIdentity> = {
  'alo-labs-web': {
    id: 'alo-labs-web',
    name: 'ALO Labs',
    shortLabel: 'ALO',
    domain: 'https://alolabs.net',
    accentRole: 'primary',
    iconName: 'globe',
    description: 'Official ALO Labs parent brand and corporate website.',
  },
  'alo-ai': {
    id: 'alo-ai',
    name: 'ALO AI',
    shortLabel: 'AI',
    domain: 'https://ai.alolabs.net',
    accentRole: 'accent',
    iconName: 'cpu',
    description: 'AI infrastructure, model routing, provider management, and analytics.',
  },
  'alo-gateway': {
    id: 'alo-gateway',
    name: 'ALO Gateway',
    shortLabel: 'GW',
    domain: 'https://ai.alolabs.net',
    accentRole: 'primary',
    iconName: 'radio',
    description: 'Standalone HTTP SMS, OTP, email, and Android SIM relay platform.',
  },
  'alo-control-center': {
    id: 'alo-control-center',
    name: 'ALO Control Center',
    shortLabel: 'CC',
    accentRole: 'secondary',
    iconName: 'shield',
    description: 'Enterprise administration, system health, security, and governance.',
  },
  'alo-agentos': {
    id: 'alo-agentos',
    name: 'ALO AgentOS',
    shortLabel: 'AG',
    accentRole: 'accent',
    iconName: 'workflow',
    description: 'Autonomous agent workflows, execution monitoring, and permissions.',
  },
  'alo-developer-platform': {
    id: 'alo-developer-platform',
    name: 'ALO Developer Platform',
    shortLabel: 'DEV',
    accentRole: 'primary',
    iconName: 'code',
    description: 'API keys, SDKs, webhooks, and developer integration guides.',
  },
  urece: {
    id: 'urece',
    name: 'URECE',
    shortLabel: 'UR',
    accentRole: 'primary',
    iconName: 'layers',
    description: 'Engineering workspace, inspection, blueprints, and verification.',
  },
  rea: {
    id: 'rea',
    name: 'REA',
    shortLabel: 'RE',
    accentRole: 'secondary',
    iconName: 'search',
    description: 'Investigation workspace, evidence, and reverse-engineering analysis.',
  },
  rvm: {
    id: 'rvm',
    name: 'RVM',
    shortLabel: 'RV',
    accentRole: 'primary',
    iconName: 'check-circle',
    description: 'Verification, testing, validation, and evidence reports.',
  },
  'digital-human': {
    id: 'digital-human',
    name: 'Digital Human',
    shortLabel: 'DH',
    accentRole: 'accent',
    iconName: 'user',
    description: 'Conversational digital human avatars and interaction tools.',
  },
  'alo-voice': {
    id: 'alo-voice',
    name: 'ALO Voice',
    shortLabel: 'VO',
    accentRole: 'primary',
    iconName: 'mic',
    description: 'Voice synthesis, recognition, and telephony pipelines.',
  },
  'alo-image-studio': {
    id: 'alo-image-studio',
    name: 'ALO Image Studio',
    shortLabel: 'IM',
    accentRole: 'accent',
    iconName: 'image',
    description: 'Generative visual tooling and brand media workflows.',
  },
};

/** WCAG 2.2 relative luminance and contrast ratio calculator for hex colors. */
export function contrastRatio(hexA: string, hexB: string): number {
  const lum = (hex: string) => {
    const clean = hex.replace('#', '');
    const rgb = [0, 2, 4].map((i) => parseInt(clean.slice(i, i + 2), 16) / 255);
    const linear = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  };
  const a = lum(hexA);
  const b = lum(hexB);
  const [hi, lo] = a >= b ? [a, b] : [b, a];
  return Number(((hi + 0.05) / (lo + 0.05)).toFixed(2));
}
