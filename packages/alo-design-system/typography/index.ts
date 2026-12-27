/**
 * ALO Labs Universal Typography System
 * Primary: Inter | Display: Space Grotesk | Monospace: JetBrains Mono
 */

export const ALO_FONT_FAMILIES = {
  sans: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  display: '"Space Grotesk", "Inter", -apple-system, BlinkMacSystemFont, sans-serif',
  mono: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
} as const;

export interface AloTypeStyle {
  fontFamily: string;
  fontSize: string;
  lineHeight: string;
  fontWeight: number;
  letterSpacing: string;
}

export const ALO_TYPE_SCALE: Record<string, AloTypeStyle> = {
  display: {
    fontFamily: ALO_FONT_FAMILIES.display,
    fontSize: '2rem',
    lineHeight: '2.375rem',
    fontWeight: 700,
    letterSpacing: '-0.025em',
  },
  h1: {
    fontFamily: ALO_FONT_FAMILIES.display,
    fontSize: '1.5rem',
    lineHeight: '2rem',
    fontWeight: 700,
    letterSpacing: '-0.02em',
  },
  h2: {
    fontFamily: ALO_FONT_FAMILIES.display,
    fontSize: '1.25rem',
    lineHeight: '1.75rem',
    fontWeight: 600,
    letterSpacing: '-0.015em',
  },
  h3: {
    fontFamily: ALO_FONT_FAMILIES.sans,
    fontSize: '1rem',
    lineHeight: '1.5rem',
    fontWeight: 600,
    letterSpacing: '-0.01em',
  },
  body: {
    fontFamily: ALO_FONT_FAMILIES.sans,
    fontSize: '0.9375rem',
    lineHeight: '1.375rem',
    fontWeight: 400,
    letterSpacing: '0em',
  },
  bodySm: {
    fontFamily: ALO_FONT_FAMILIES.sans,
    fontSize: '0.875rem',
    lineHeight: '1.25rem',
    fontWeight: 400,
    letterSpacing: '0em',
  },
  label: {
    fontFamily: ALO_FONT_FAMILIES.sans,
    fontSize: '0.8125rem',
    lineHeight: '1.125rem',
    fontWeight: 600,
    letterSpacing: '0.01em',
  },
  caption: {
    fontFamily: ALO_FONT_FAMILIES.sans,
    fontSize: '0.75rem',
    lineHeight: '1rem',
    fontWeight: 500,
    letterSpacing: '0.02em',
  },
  mono: {
    fontFamily: ALO_FONT_FAMILIES.mono,
    fontSize: '0.8125rem',
    lineHeight: '1.25rem',
    fontWeight: 400,
    letterSpacing: '0em',
  },
};
