# ALO Component Catalog

Shared UI primitives live in `packages/alo-design-system/components/index.tsx`, `layouts/index.tsx`, and `styles/components.css`.

## 1. Brand & Navigation

### `AloBrandLockup` (package) / `AloBrandMark` (portal adapter)
- **Props:** `productName?: string`, `tagline?: string` (default `"Intelligence. Engineered."`), `monogram?: string` (default `"AL"`), `href?: string`.
- **Accessibility:** Monogram box marked `aria-hidden="true"` so screen readers announce the text wordmark once.
- **Note:** Temporary typographic monogram pending official SVG logo source.

### `AloAppShell` (`layouts/index.tsx`)
- Responsive shell with skip link (`#main-content`), labeled `<aside>` sidebar, header slot, and main content area.

### `AloThemeToggle` (`platform/frontend/components/AloThemeToggle.tsx`)
- Client-side Light/Dark toggle updating `data-theme` on `<html>` and persisting to `localStorage['alo-theme']`.
- Includes dynamic `aria-label` and `title` plus icon + visible text label.

## 2. Actions & Containers

### `AloButton`
- **Variants:** `primary`, `accent`, `secondary`, `danger`.
- **Accessibility:** Minimum `40px` height on web (48dp touch target required on Android), visible `:focus-visible` ring using `--alo-focus`, `disabled` state reduces opacity without removing label clarity.
- **Danger Button Fix:** Uses `--alo-on-error` (`#FFFFFF` Light, `#0B1020` Dark) to maintain `>= 6.47:1` contrast in both themes.

### `AloCard`
- Surface-colored container with `1px solid var(--alo-border)`, `12px` radius (`--alo-radius-lg`), subtle elevation shadow.

## 3. Feedback & States (Non-Color-Only)
All semantic components pair color with an explicit text symbol from `ALO_STATUS_SYMBOLS` (`icons/index.ts`):

| Tone | Symbol | Label |
| --- | --- | --- |
| `success` | `✓` | Success |
| `warning` | `!` | Warning |
| `error` | `×` | Error |
| `info` | `i` | Info |
| `neutral` | `○` | Pending |

### `AloStatusBadge`
- **Props:** `tone?: 'success' | 'warning' | 'error' | 'info' | 'neutral'`, `label: string`.

### `AloAlert`
- **Props:** `tone?: 'success' | 'warning' | 'error' | 'info'`, `title?: string`, `children`.
- **Accessibility:** Renders `role="alert"` for errors and `role="status"` for informational/warning/success notices.

### `AloEmptyState`
- Dashed border container with display heading, descriptive copy, and optional action button.

### `AloSkeleton`
- Shimmer placeholder automatically disabled when `prefers-reduced-motion: reduce` is active.
