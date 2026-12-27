# ALO Color, Typography & Layout Tokens

Source of truth: `packages/alo-design-system/tokens/tokens.json` (`v1.0.0`).

## 1. Official Brand Core Colors

| Token | Hex | Purpose |
| --- | --- | --- |
| `brand.orange` | `#F4510B` | Innovation/energy accent, logo pulse dot, decorative borders |
| `brand.orangeAccessibleLight` | `#C23D05` | Accessible orange fill/text on light backgrounds |
| `brand.orangeAccessibleDark` | `#FF7A3D` | Accessible orange fill/text on dark backgrounds |
| `brand.blue` | `#1454B8` | Primary brand interactive color (Light mode) |
| `brand.blueHover` | `#0F4191` | Primary hover (Light mode) |
| `brand.blueAccessibleDark` | `#5B9BFF` | Primary interactive color (Dark mode) |
| `brand.navy` | `#101D50` | Secondary brand color, Light headings, monogram container |
| `brand.navyDeep` / `bgDark` | `#0B1020` | Dark mode background canvas |
| `brand.white` | `#FFFFFF` | Light mode card surface & contrast foreground |
| `brand.bgLight` | `#F6F8FC` | Light mode background canvas |
| `brand.borderLight` | `#E2E8F0` | Light mode subtle dividers |
| `brand.mutedLight` | `#64748B` | Reference muted swatch |
| `brand.mutedLightAccessible` | `#475569` | Production Light muted text (WCAG AA across all light surfaces) |
| `brand.mutedDark` | `#94A3B8` | Production Dark muted text |

## 2. Semantic Token Mapping (Light vs Dark)

| Role | Light Token | Dark Token |
| --- | --- | --- |
| Primary / On Primary | `#1454B8` / `#FFFFFF` | `#5B9BFF` / `#0B1020` |
| Secondary / On Secondary | `#101D50` / `#FFFFFF` | `#1A2B66` / `#FFFFFF` |
| Accent / On Accent | `#C23D05` / `#FFFFFF` | `#FF7A3D` / `#0B1020` |
| Background | `#F6F8FC` | `#0B1020` |
| Surface | `#FFFFFF` | `#111A33` |
| Surface Elevated | `#EEF2F9` | `#182447` |
| Text (Heading) | `#101D50` | `#F8FAFC` |
| Text (Body) | `#1E293B` | `#E2E8F0` |
| Text (Muted) | `#475569` | `#94A3B8` |
| Border / Strong | `#E2E8F0` / `#CBD5E1` | `#223057` / `#33477D` |
| Success | `#047857` (bg `#ECFDF5`) | `#34D399` (bg `rgba(16,185,129,0.14)`) |
| Warning | `#B45309` (bg `#FFFBEB`) | `#FBBF24` (bg `rgba(245,158,11,0.14)`) |
| Error / On Error | `#B91C1C` / `#FFFFFF` (bg `#FEF2F2`) | `#F87171` / `#0B1020` (bg `rgba(239,68,68,0.14)`) |
| Info | `#1454B8` (bg `#EFF6FF`) | `#60A5FA` (bg `rgba(20,84,184,0.22)`) |
| Focus Ring | `#1454B8` | `#5B9BFF` |

## 3. Verified WCAG 2.2 AA Contrast Ratios
Computed programmatically with the WCAG relative-luminance formula via Node (all interactive/text pairings target `>= 4.5:1`; focus indicator targets `>= 3.0:1`):

| Pairing | Ratio | Min | Result |
| --- | --- | --- | --- |
| Light heading (`#101D50`) on bg (`#F6F8FC`) | 15.04:1 | 4.5:1 | PASS |
| Light body (`#1E293B`) on surface (`#FFFFFF`) | 14.63:1 | 4.5:1 | PASS |
| Light muted (`#475569`) on surface (`#FFFFFF`) | 7.58:1 | 4.5:1 | PASS |
| Light muted (`#475569`) on bg (`#F6F8FC`) | 7.13:1 | 4.5:1 | PASS |
| Light muted (`#475569`) on elevated (`#EEF2F9`) | 6.75:1 | 4.5:1 | PASS |
| Light onPrimary (`#FFFFFF`) on primary (`#1454B8`) | 7.02:1 | 4.5:1 | PASS |
| Light onSecondary (`#FFFFFF`) on secondary (`#101D50`) | 15.99:1 | 4.5:1 | PASS |
| Light onAccent (`#FFFFFF`) on accent (`#C23D05`) | 5.30:1 | 4.5:1 | PASS |
| Raw orange reference (`#FFFFFF` on `#F4510B`) | 3.48:1 | 4.5:1 | FAIL (logo/decorative only; do not use for body/btn text) |
| Light success (`#047857`) on `#ECFDF5` | 5.21:1 | 4.5:1 | PASS |
| Light warning (`#B45309`) on `#FFFBEB` | 4.84:1 | 4.5:1 | PASS |
| Light error (`#B91C1C`) on `#FEF2F2` | 5.91:1 | 4.5:1 | PASS |
| Light danger button (`#FFFFFF` on `#B91C1C`) | 6.47:1 | 4.5:1 | PASS |
| Light info (`#1454B8`) on `#EFF6FF` | 6.45:1 | 4.5:1 | PASS |
| Light `borderStrong` (`#CBD5E1`) on `#FFFFFF` | 1.48:1 | 3.0:1 | Decorative divider only; focus uses `#1454B8` (7.02:1) |
| Dark heading (`#F8FAFC`) on bg (`#0B1020`) | 18.10:1 | 4.5:1 | PASS |
| Dark body (`#E2E8F0`) on surface (`#111A33`) | 13.97:1 | 4.5:1 | PASS |
| Dark muted (`#94A3B8`) on surface (`#111A33`) | 6.72:1 | 4.5:1 | PASS |
| Dark muted (`#94A3B8`) on bg (`#0B1020`) | 7.38:1 | 4.5:1 | PASS |
| Dark muted (`#94A3B8`) on elevated (`#182447`) | 5.93:1 | 4.5:1 | PASS |
| Dark onPrimary (`#0B1020`) on primary (`#5B9BFF`) | 6.83:1 | 4.5:1 | PASS |
| Dark onSecondary (`#FFFFFF`) on secondary (`#1A2B66`) | 13.28:1 | 4.5:1 | PASS |
| Dark onAccent (`#0B1020`) on accent (`#FF7A3D`) | 7.31:1 | 4.5:1 | PASS |
| Dark danger button (`#0B1020` on `#F87171`) | 6.84:1 | 4.5:1 | PASS |
| Dark success (`#34D399`) on surface (`#111A33`) | 8.96:1 | 4.5:1 | PASS |
| Dark warning (`#FBBF24`) on surface (`#111A33`) | 10.32:1 | 4.5:1 | PASS |
| Dark error (`#F87171`) on surface (`#111A33`) | 6.23:1 | 4.5:1 | PASS |
| Dark info (`#60A5FA`) on surface (`#111A33`) | 6.77:1 | 4.5:1 | PASS |

*Note:* Dark danger button foreground was corrected from `#FFFFFF` (2.77:1 FAIL) to `--alo-on-error: #0B1020` (6.84:1 PASS) in both CSS (`tokens.css` / `components.css` / `globals.css`) and Android (`Theme.kt`).

## 4. Typography Scale
- **Display:** `Space Grotesk` (headings, stats, brand lockup)
- **Primary / Body:** `Inter` (UI controls, tables, copy)
- **Monospace:** `JetBrains Mono` (device IDs, API keys, OTP/webhook payloads)

| Step | Size | Line Height | Weight | Tracking |
| --- | --- | --- | --- | --- |
| `display` | 32 px (`2rem`) | 38 px | 700 | `-0.025em` |
| `h1` | 24 px (`1.5rem`) | 32 px | 700 | `-0.02em` |
| `h2` | 20 px (`1.25rem`) | 28 px | 600 | `-0.015em` |
| `h3` | 16 px (`1rem`) | 24 px | 600 | `-0.01em` |
| `body` | 15 px (`0.9375rem`) | 22 px | 400 | `0` |
| `bodySm` | 14 px (`0.875rem`) | 20 px | 400 | `0` |
| `label` | 13 px (`0.8125rem`) | 18 px | 600 | `0.01em` |
| `caption` | 12 px (`0.75rem`) | 16 px | 500 | `0.02em` |
| `mono` | 13 px (`0.8125rem`) | 20 px | 400 | `0` |

## 5. Spacing, Radii & Responsive Grid
- **8px Spacing Scale:** `0`, `4px` (0.5), `8px` (1), `16px` (2), `24px` (3), `32px` (4), `40px` (5), `48px` (6), `64px` (8), `80px` (10).
- **Border Radius:** `sm` 6px, `md` 8px, `lg` 12px, `xl` 16px, `pill` 9999px (Android M3 shapes aligned to `8.dp` / `12.dp` / `16.dp`).
- **Grid:** Mobile `< 640px` (4 cols, 16px gutter), Tablet `640px–1023px` (8 cols, 16px gutter), Desktop `>= 1024px` (12 cols, 24px gutter, max 1440px).
