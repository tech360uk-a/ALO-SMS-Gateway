# ALO Labs Brand Guidelines

- **Organization:** ALO Labs
- **Tagline:** *Intelligence. Engineered.*
- **Official Website:** `https://alolabs.net`
- **Primary Platform Domain:** `https://ai.alolabs.net`
- **Design System Version:** `1.0.0`

## 1. Brand Personality & Pillars
ALO Labs builds precision engineering, AI infrastructure, and communications platforms.

| Color Role | Hex | Meaning |
| --- | --- | --- |
| ALO Orange | `#F4510B` | Innovation, energy, and decisive action (brand accents & mark dot) |
| ALO Blue | `#1454B8` | Intelligence, technology, and trust (primary interactive role in Light mode) |
| ALO Navy | `#101D50` | Engineering rigor, stability, and professionalism (headings & lockup container) |
| White | `#FFFFFF` | Clarity, breathing room, and visual balance |

## 2. Official Logo Asset Status
- **Status:** `BLOCKED` (awaiting official SVG / high-resolution PNG source file).
- No logo image or SVG existed in this workspace or was supplied in the prompt attachments.
- In accordance with brand integrity rules, we **did not** fabricate or recreate an unseen logo mark.
- **Temporary Lockup:** Both web (`AloBrandMark.tsx`, `AloBrandLockup`) and preview templates use a minimal typographic monogram (`AL` on `#101D50` with a `#F4510B` pulse dot) paired with `ALO Labs` + product name + *Intelligence. Engineered.*
- **Replacement Procedure:** Once the official SVG is supplied, place light/dark variants in `packages/alo-design-system/assets/` and swap only the inner `.alo-brand-monogram` element.

## 3. Clear Space & Sizing Rules
- Minimum digital lockup height: **32 px** (compact navigation) / **40 px** (auth & hero headers).
- Clear space: at least `0.5×` monogram height on all four sides.
- Product co-branding format: `ALO Labs · <Product Name>` (e.g., `ALO Labs · Gateway`, `ALO Labs · Admin`).

## 4. Do / Don't
**Do:**
- Pair every semantic status color with a visible symbol and text label (`✓`, `!`, `×`, `i`, `○`).
- Use WCAG-accessible variants (`#C23D05` light accent fill, `#FF7A3D` dark accent text/fill, `#5B9BFF` dark primary) for interactive text and buttons.
- Preserve both Light (`#F6F8FC`) and Dark (`#0B1020`) themes with consistent contrast and hierarchy.

**Don't:**
- Do not place white text directly on raw `#F4510B` orange (3.48:1 fails WCAG AA 4.5:1 for normal text).
- Do not stretch, distort, recolor, or recreate an unofficial logo icon.
- Do not rely on color alone to convey online/offline, battery health, or error states.
