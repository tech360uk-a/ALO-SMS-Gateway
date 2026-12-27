# @alo-labs/design-system

Centralized brand tokens, light/dark themes, typography scale, 12/8/4-column responsive grid, and zero-dependency UI primitives for the **ALO Labs** ecosystem (*Intelligence. Engineered.*).

- **Official website:** https://alolabs.net
- **Primary platform domain:** https://ai.alolabs.net
- **Logo asset status:** Official SVG/PNG source not attached during initial generation; temporary geometric monogram (`AL` with Orange `#F4510B` pulse dot) is used until the official vector asset is supplied.

## Structure
- `tokens/` — `tokens.json` (W3C-compatible) and typed `index.ts` including WCAG contrast helper and product identity registry.
- `themes/compose/` — `AloDesignTokens.kt` for Android Jetpack Compose products.
- `typography/` — `Inter`, `Space Grotesk`, and `JetBrains Mono` type scale definitions.
- `styles/` — `tokens.css` (Light/Dark CSS variables + 12/8/4 grid + reduced motion) and `components.css`.
- `components/` — Reusable React primitives (`AloBrandLockup`, `AloButton`, `AloCard`, `AloStatusBadge`, `AloAlert`, `AloEmptyState`, `AloSkeleton`).
- `layouts/` — Accessible `AloAppShell` dashboard layout template.
- `icons/` — Semantic icon registry and non-color-only status symbols.
- `templates/` — Self-contained Light/Dark reference HTML preview.
- `examples/` — Product configuration example.

## Docker-Safe Consumption
Projects built from isolated Docker contexts (e.g., `platform/frontend` building with context `./frontend`) should consume synced copies of `styles/tokens.css` and `styles/components.css` until Docker build contexts are promoted to the repository root.
