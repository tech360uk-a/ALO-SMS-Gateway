/**
 * ALO Labs Universal Brand Identity — Semantic Icon Registry
 * Pairs every ecosystem product and status with accessible text + stroke guidelines.
 * Never communicate status with color alone.
 */

export const ALO_ICON_GUIDELINES = {
  strokeWidth: 1.75,
  gridSize: 24,
  minTouchTargetPx: 48,
  defaultColorRole: 'currentColor',
} as const;

export const ALO_STATUS_SYMBOLS = {
  success: { symbol: '✓', label: 'Success' },
  warning: { symbol: '!', label: 'Warning' },
  error: { symbol: '×', label: 'Error' },
  info: { symbol: 'i', label: 'Info' },
  pending: { symbol: '○', label: 'Pending' },
} as const;

export const ALO_PRODUCT_ICONS = {
  'alo-labs-web': 'globe',
  'alo-ai': 'cpu',
  'alo-gateway': 'radio',
  'alo-control-center': 'shield',
  'alo-agentos': 'workflow',
  'alo-developer-platform': 'code',
  urece: 'layers',
  rea: 'search',
  rvm: 'check-circle',
  'digital-human': 'user',
  'alo-voice': 'mic',
  'alo-image-studio': 'image',
} as const;
