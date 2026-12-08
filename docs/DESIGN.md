# PerpTail Design System (`docs/DESIGN.md`)

**Aesthetic thesis:** *Encrypted trading terminal meets classified broadsheet.*  
PerpTail audits perpetual-futures trade signals with CoinGecko data and enforces pre-trade risk guardrails before signing on Solana (Drift devnet). The interface strips away retail-trading noise—no rainbow gradients, no glowing dashboard cards, no decorative illustrations—leaving near-black editorial surfaces, hairline rules, and a single chartreuse signal light (`#c5ff4a`) that marks what is **verified, real, and executable**.

---

## 1. Color System

Strictly monochrome neutrals + **one** primary signal hue (**Signal Lime `#c5ff4a`**) + **one** semantic danger hue (**Muted Red `#ff5d5d`**) + muted amber reserved **solely** for non-blocking soft warnings. No cyan, no purple, no secondary brand accents.

### Dark Theme (Default)

| Role | Token | Hex / Value | Contrast on `#1f1f1f` | Usage |
|---|---|---|---|---|
| Void Black | `--bg-void` | `#000000` | — | Sticky top navigation bar, footer, inline code wells |
| Canvas | `--bg-canvas` | `#060606` | — | Dominant page background |
| Card Surface | `--bg-surface` | `#1f1f1f` | — | Content panels, tables, forms (`radius: 0px`) |
| Raised Surface | `--bg-surface-2` | `#252525` | — | Inputs, metric wells, code/assumption blocks, table headers |
| Hover Surface | `--bg-surface-3` | `#313131` | — | Interactive hover states, raised popovers |
| Hairline Border | `--border-subtle` | `#2e2e2e` | — | Card outlines, dense table row dividers |
| Strong Border | `--border-strong` | `#3d3d3d` | — | Active borders, button outlines, focusable controls |
| Disabled Outline | `--border-muted` | `#525252` | — | Inactive/disabled controls, illiquid venue cells |
| Display Ink | `--text-primary` | `#ffffff` | `16.5:1` | Headlines, hero metrics, primary table figures |
| Body Ink | `--text-body` | `#e5e5e5` | `13.1:1` | Paragraphs, check descriptions, form values |
| Secondary Ink | `--text-secondary` | `#b5b5b5` | `8.1:1` | Subheadings, table column headers, captions |
| Muted / Helper | `--text-muted` | `#8f8f8f` | `5.1:1` | Bracketed metadata stamps, plain-English hints (WCAG AA ≥ 4.5:1) |
| Inverse Ink | `--text-inverse` | `#000000` | `17.8:1` on lime | Text on filled `#c5ff4a` CTA buttons and logo tile |
| Signal Lime | `--accent` | `#c5ff4a` | `14.3:1` | Primary CTA fill, verified/real signal, Real R, guardrails passed, profit numbers, Solana venue highlight, italic headline accent word |
| Olive Depth | `--lime-dim` | `#597321` | — | Subtle lime dividers and low-emphasis borders |
| Muted Red | `--loss` / `--loss-text` | `#ff5d5d` / `#ff7575` | `5.8:1` / `6.9:1` | Negative R, liquidation breach, blocked execution, failed hard guardrails, down candles |
| Soft Warning Amber | `--warn` / `--warn-text` | `#e6b84c` / `#f0c966` | `9.2:1` / `10.5:1` | Soft guardrail warnings (`stop_liq_buffer`, `margin_fits`, `fees`) and moderate 15–35% funding APR only |

### Light Theme (`[data-theme="light"]`)

Light mode inverts the broadsheet to crisp newsprint (`#f5f5f2` canvas, `#ffffff` cards, `#ebebea` raised, `#d4d4d0` hairlines, `#0a0a0a` primary ink, `#555555` muted ink). For WCAG AA text contrast on white, lime text/borders shift to deep olive **`#3f5900`** (`7.8:1`), while primary CTA buttons keep the signature `#c5ff4a` fill with `#000000` ink and a `1px solid #3f5900` outline.

---

## 2. Typography

All three font families are self-hosted at build time via `next/font/google`:

1. **Display — `PT Serif`** (`--font-pt-serif`, weight `400`, normal + italic; Google Fonts ships PT Serif starting at 400, which is the rendered weight browsers use for 300).
   - Used for page headlines, hero display titles, and major section titles.
   - Tight negative tracking (`-0.025em` to `-0.035em`), tight leading (`0.95` to `1.12`), `text-wrap: balance`, `"liga" 1, "dlig" 1`.
   - **One italic accent word rule:** Each major headline may highlight **at most one** word in `italic` Signal Lime (`#c5ff4a`), e.g. *"Which perp signal is telling the **truth**?"*.
2. **UI & Body — `Inter Tight`** (`--font-inter-tight`, weights `400`, `500`, `600`).
   - Owns all navigation, buttons, body copy (`≥ 14px`, leading `1.55`, `text-wrap: pretty`), helper explanations, and metadata stamps.
   - **Bracketed Metadata Stamps:** `11px–12px`, `500` weight, `uppercase`, `0.18em–0.22em` tracking, literal square brackets (`[ SIGNAL AUDIT ]`, `[ DEVNET ONLY ]`, `[ SOLANA ]`), paired with right-aligned sequence indices (`A 01`, `A 02`) where sections are ordered.
3. **Data & Proof — `JetBrains Mono`** (`--font-jetbrains-mono`, weights `400`, `500`, `600`) with `font-variant-numeric: tabular-nums`.
   - Used for every numeric readout: prices, R multiples, funding APRs, basis, sizes, liquidation prices, timestamps, pool IDs, and Solana transaction signatures.

---

## 3. Surfaces, Geometry & Elevation

- **Surface stack:** `#000000` (header/code wells) → `#060606` (canvas) → `#1f1f1f` (cards) → `#252525` (raised panels/inputs) → `#313131` (hover).
- **Radii (near-sharp by design):**
  - Cards, panels, tables: **`0px`**
  - Buttons, inputs, code panels, logo tile: **`4px`**
  - Tags / badges: **`2px`**
  - Status pills ONLY (`[ DEVNET ONLY ]`, `✓ GUARDRAILS PASSED`, `BLOCKED`): **`9999px`**
- **Elevation:** Depth is communicated by border steps and surface lightness—**zero drop shadows** on cards, modals, or tables.
- **Single Glow Rule:** `0 0 8px 0 rgba(197, 255, 74, 0.45)` appears **only** on primary Signal Lime CTA buttons (and the brand logo tile). Never on cards, charts, or blocked buttons.
- **Neon Section Divider:** A single `6px` full-width solid `#c5ff4a` rule separates the landing hero on `/` from the live proof dossier below. Strictly once per page maximum.

---

## 4. Trading-Specific Semantics & Charts

- **Monitor Heatmap:** Solana venues (`is_solana: true`) are placed first and framed with a subtle lime tint and `[ SOLANA ]` stamp. Negative APR (longs paid) uses lime tint; moderate 15–35% APR uses muted amber; heavy ≥ 35% APR uses muted red. Illiquid venues (`liquid === false`) render greyed-out with an accessible `"low liquidity, excluded from spread"` tooltip.
- **Audit Equity Curve:** Claimed R plots as a **dashed mid-gray (`#8f8f8f`)** line; Real R plots as a **solid Signal Lime (`#c5ff4a`)** line so the reality gap is readable at a glance.
- **Analyzer Candlesticks (`lightweight-charts`):** Up candles `#c5ff4a`, down candles `#ff5d5d`, entry line `#ffffff`, stop line `#ff5d5d` dashed, TP lines `#c5ff4a` dotted. Historical signal markers render as compact arrow-only markers (zero overlapping text clutter on 30d views), with full signal details shown cleanly in a hover/crosshair HUD bar above the chart.
- **Risk Guardrail (`/trade`):** Hard checks (`hard: true`) use lime (pass) vs muted red (fail, blocks execution). Soft checks (`hard: false`, including `stop_liq_buffer`) use lime (pass) vs muted amber (non-blocking warning). The **Execute on Drift devnet** button carries the lime fill + glow only when unblocked and wallet-ready; while blocked, it drops to a flat muted-red disabled state with explicit failure reasons.

---

## 5. Motion & Accessibility

- **Motion:** Fast, purposeful transitions (`150ms–200ms` ease-out) for hover, focus, and state shifts. All transitions and animations honor `@media (prefers-reduced-motion: reduce)`.
- **Accessibility:** All body and helper text targets WCAG AA (`≥ 4.5:1`), all interactive elements have a visible `2px solid var(--accent)` `:focus-visible` outline, hit targets meet mobile ergonomics, and every page adapts down to `390px` with zero horizontal page scroll.
