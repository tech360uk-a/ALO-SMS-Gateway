# ALO Design System Architecture

## 1. Repository Layout
The centralized design system lives at `packages/alo-design-system/`:

```text
packages/alo-design-system/
├── package.json
├── tokens/
│   ├── tokens.json          # Platform-agnostic Design Tokens format (v1.0.0)
│   └── index.ts             # Typed tokens, ALO_THEMES, ALO_PRODUCTS (12 products), contrastRatio()
├── typography/
│   └── index.ts             # Inter, Space Grotesk, JetBrains Mono scale
├── icons/
│   └── index.ts             # Stroke/grid rules, non-color-only status symbols, product icon map
├── themes/
│   └── compose/
│       └── AloDesignTokens.kt # Canonical Jetpack Compose color tokens
├── styles/
│   ├── tokens.css           # Light/Dark CSS custom properties, 4/8/12 grid, a11y base
│   └── components.css       # Lockup, card, button, badge, alert, skeleton, empty state
├── components/
│   └── index.tsx            # React UI primitives
├── layouts/
│   └── index.tsx            # AloAppShell responsive shell
├── templates/
│   └── dashboard.html       # Standalone Light/Dark HTML preview
├── examples/
│   └── product-config.example.ts
└── documentation/
    └── README.md
```

## 2. Platform Adapter Strategy

### Web Portal (`platform/frontend/` — Next.js 14)
- **Constraint:** `platform/docker-compose.yml` builds the `frontend` image using `./frontend` as its Docker build context (`COPY . .`). Importing directly from `../../../packages/alo-design-system/...` would break Docker builds on Ubuntu servers.
- **Adapter:** A synced copy of `packages/alo-design-system/styles/tokens.css` is placed at `platform/frontend/styles/alo-tokens.css` and imported by `platform/frontend/app/globals.css`.
- **Backwards Compatibility:** Existing CSS variables (`--bg`, `--panel`, `--panel-2`, `--text`, `--muted`, `--accent`, `--accent-2`, `--danger`, `--ok`, `--warn`, `--border`) are aliased to `--alo-*` tokens so all portal views inherit both Light and Dark themes immediately.
- **Future Upgrade:** If the Docker build context is later promoted to the repository root, `platform/frontend` can consume `@alolabs/design-system` directly via npm/pnpm workspaces.

### Android App (`app/` — Kotlin & Jetpack Compose)
- **Adapter:** Canonical tokens live in `packages/alo-design-system/themes/compose/AloDesignTokens.kt` and are mirrored in `app/src/main/java/com/example/ui/theme/Color.kt`.
- **Compatibility Aliases:** ~140 references across Android screens use legacy identifiers (`ObsidianBg`, `CyanElectric`, `EmeraldSignal`, `AmberTelemetry`, `CoralAlert`, etc.). Those aliases are preserved and remapped directly to the official ALO Labs tokens in `Color.kt`, enabling zero-breakage migration.
- **Typography:** Bundled local font assets already exist at `app/src/main/res/font/inter.ttf`, `space_grotesk.ttf`, and `jetbrains_mono.ttf`, wired in `Type.kt`.

## 3. Theme Switching Mechanics (Web)
- Default theme on initial visit: `dark` (preserves continuity for existing Gateway operators).
- Toggle control: `platform/frontend/components/AloThemeToggle.tsx` switches `document.documentElement.setAttribute('data-theme', 'light' | 'dark')` and persists to `localStorage` under key `alo-theme`.
- Anti-FOUC inline script runs inside `<head>` in `app/layout.tsx` before first paint, paired with `suppressHydrationWarning` on `<html>`.

## 4. Font Loading Note (Web Offline/Docker Safety)
- `platform/frontend/styles/alo-tokens.css` declares `"Inter"`, `"Space Grotesk"`, and `"JetBrains Mono"` with full system font fallbacks rather than remote `next/font/google` downloads, preventing build failures in restricted/offline Docker builds. Self-hosted `.woff2` files can be added later under `platform/frontend/public/fonts/`.

## 5. Rollback Strategy
- **Web:** Revert `platform/frontend/app/layout.tsx`, `app/globals.css`, `dashboard/layout.tsx`, `admin/layout.tsx`, `login/page.tsx`, `register/page.tsx`, and remove `styles/alo-tokens.css`, `components/AloBrandMark.tsx`, `components/AloThemeToggle.tsx`.
- **Android:** Revert `app/src/main/java/com/example/ui/theme/Color.kt` and `Theme.kt`.
- No database migrations, API routes, backend logic, or secrets were touched.
