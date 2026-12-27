# ALO Product Design Matrix

Only statuses allowed by the directive are used: `IMPLEMENTED`, `PARTIAL`, `MISSING`, `FAIL`, `NOT TESTED`, `BLOCKED`.

| # | Product | Domain / Location | Design System Status | Runtime / Visual Verification | Notes |
| --- | --- | --- | --- | --- | --- |
| 1 | **ALO Gateway (Web Portal & Super Admin)** | `https://ai.alolabs.net` (`platform/frontend/`) | `IMPLEMENTED` | `NOT TESTED` | Migrated to `--alo-*` Light/Dark tokens via Docker-safe `styles/alo-tokens.css`; `AloBrandMark`, `AloThemeToggle`, skip links, `aria-current`, and mobile responsive sidebar added. No `node_modules` / Docker / browser available in this sandbox to run `next build` or capture screenshots. |
| 2 | **ALO Gateway (Android App)** | `app/` (Kotlin / Jetpack Compose) | `IMPLEMENTED` | `NOT TESTED` | `Color.kt`, `Theme.kt`, and existing `Type.kt` (`Inter`, `Space Grotesk`, `JetBrains Mono`) updated to canonical ALO Labs Light/Dark M3 schemes with full legacy alias compatibility and `onError = AloBgDark`. Visual inspection on emulator requires streaming preview. |
| 3 | **ALO Gateway (Backend API)** | `platform/backend/` (NestJS) | `IMPLEMENTED` | `NOT TESTED` | Headless HTTP/JSON API; no UI surface to theme. Existing endpoints untouched. |
| 4 | **ALO Labs Corporate Website** | `https://alolabs.net` | `BLOCKED` | `BLOCKED` | Repository is not present in this workspace. |
| 5 | **ALO AI** | `https://ai.alolabs.net` (separate app repo) | `BLOCKED` | `BLOCKED` | Repository is not present in this workspace. Token config defined in `ALO_PRODUCTS['alo-ai']`. |
| 6 | **ALO Control Center** | External repo | `BLOCKED` | `BLOCKED` | Repository is not present in this workspace. Token config defined in `ALO_PRODUCTS['alo-control-center']`. |
| 7 | **ALO AgentOS** | External repo | `BLOCKED` | `BLOCKED` | Repository is not present in this workspace. Token config defined in `ALO_PRODUCTS['alo-agentos']`. |
| 8 | **ALO Developer Platform** | External repo | `BLOCKED` | `BLOCKED` | Repository is not present in this workspace. Token config defined in `ALO_PRODUCTS['alo-developer-platform']`. |
| 9 | **URECE** | External repo | `BLOCKED` | `BLOCKED` | Repository is not present in this workspace. Token config defined in `ALO_PRODUCTS['urece']`. |
| 10 | **REA** | External repo | `BLOCKED` | `BLOCKED` | Repository is not present in this workspace. Token config defined in `ALO_PRODUCTS['rea']`. |
| 11 | **RVM** | External repo | `BLOCKED` | `BLOCKED` | Repository is not present in this workspace. Token config defined in `ALO_PRODUCTS['rvm']`. |
| 12 | **Digital Human** | External repo | `BLOCKED` | `BLOCKED` | Repository is not present in this workspace. Token config defined in `ALO_PRODUCTS['digital-human']`. |
| 13 | **ALO Voice** | External repo | `BLOCKED` | `BLOCKED` | Repository is not present in this workspace. Token config defined in `ALO_PRODUCTS['alo-voice']`. |
| 14 | **ALO Image Studio** | External repo | `BLOCKED` | `BLOCKED` | Repository is not present in this workspace. Token config defined in `ALO_PRODUCTS['alo-image-studio']`. |
| 15 | **Official Logo SVG/PNG Asset** | `packages/alo-design-system/assets/` | `BLOCKED` | `BLOCKED` | No official logo file was attached or found in the workspace. Temporary typographic monogram lockup (`AL` + `#F4510B` pulse dot) is in place. |
| 16 | **Deprecated Archive** | `alo-gateway-platform/` | `PARTIAL` | `NOT TESTED` | Intentionally left untouched per canonical repo directive. |
