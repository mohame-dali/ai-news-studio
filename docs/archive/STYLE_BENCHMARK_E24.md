# E24 Editorial Style & Motion Benchmark (`STYLE_BENCHMARK_E24.md`)

Empirical breakdown derived from direct frame and pixel inspection of the 41 chronological reference extracts (`public/assets/aistudio/frame_001_*.png` – `frame_041_*.png`) from the E24 vertical news format.

---

## 1. Canvas Geometry, Framing & Pacing

| Metric | Measured Value (Extracted Reference) | Production Target (`9:16` / `16:9`) | Implementation Token |
| :--- | :--- | :--- | :--- |
| **Source Frame Resolution** | `540 × 960` px (`9:16` portrait) | `1080 × 1920` px (`9:16`) / `1920 × 1080` (`16:9`) | `DEFAULT_RENDER_FPS = 30` |
| **Aspect Ratio** | `9:16` (`0.5625`) | `9:16` vertical & `16:9` horizontal parity | Responsive ratio via `safeZone` |
| **Editorial Segment Count** | 3 numbered stories (`1`, `2`, `3`) + branded intro/outro cards | 1–5 stories (`01`–`05` top indicator preserved per P0-A) | `totalStories` / `storyNumber` |
| **Average Visual Cut Interval** | `~3.2 s` across 11 B-roll & graphic cuts over `~36 s` editorial body | Target `3.0–3.5 s` shot cadence | `transitionDuration: 0.28` s |
| **Intro / Story Wipe Timing** | `1–2` extracted frames (`~0.25–0.35 s`) hard rectangular split panel | `0.28 s` (`~8–9` frames @ `30 fps`) | `styleTokens.transitionDurationSeconds = 0.28` |

---

## 2. Measured Hex Color Palette

Directly sampled from `frame_001` (intro coral panel), `frame_013` / `frame_039` (royal indigo cards), and `frame_033` (editorial overlay over dark B-roll):

| Role | Measured Hex / RGBA | Contrast / Usage |
| :--- | :--- | :--- |
| **Brand Coral / Alert Red** | `#FF2944` | Intro split panel (`frame_001`), active alerts, breaking wipe stripe, chart highlights |
| **Royal Editorial Indigo** | `#3323C4` → `#4938CF` | Title/outro wipe panels (`frame_013`, `frame_039`), primary brand accent, active caption word highlight on light pills |
| **Soft Lavender Highlight** | `#C5B9FF` | Secondary editorial contrast ink (`frame_039`), data series lead accent on dark backdrops |
| **Warm Paper Pill Fill** | `#FDFAF3` | Per-line caption pill background & active story badge fill (`frame_033`) |
| **High-Contrast Caption Ink** | `#0D0D09` | Crisp dark typography inside `#FDFAF3` caption pills (`frame_033`) |
| **Dark Chrome Surface** | `#020206` / `rgba(2, 2, 6, 0.90)` | Inactive story pills (`1`, `2`), top chrome bar, bottom attribution badge |
| **Crisp White Foreground** | `#FFFFFF` | Top-left channel logo mark, primary headlines on dark/indigo backgrounds |
| **Hairline Border Stroke** | `rgba(255, 255, 255, 0.22)` | Subtle `1px–1.5px` crisp container keyline |

---

## 3. Caption / Subtitle Architecture (`drawKineticSubtitles`)

Measured directly from `frame_003`–`frame_038` at `540 × 960` (2× values shown for `1080 × 1920`):

| Property | Reference Measurement | Production Token (`"e24-modern"`) |
| :--- | :--- | :--- |
| **Layout Style** | Stacked **per-line rounded rectangular pills** (tight shrink-wrapped width per line, flush left edge) | `layoutMode: "per-line-pills"`, `alignment: "left"` |
| **Horizontal Anchor** | Flush left inside safe zone (`x = 82 px @ 540w`, `~15.2%`) | `x = safeZone.left` (kept clear of bottom-left attribution and right social rail) |
| **Vertical Anchor** | Bottom-anchored stack ending at `y = 811 px @ 960h` (`84.5%`); 2-line block `75.5%–84.5%`, 3-line `70.7%–84.5%`, 5-line `60.9%–84.5%` | Bottom-anchored strictly inside P0-A `safeZone.bottom` (`75%` height) via `fitTextBoxToSafeArea` so bottom-left attribution always clears above the top pill |
| **Pill Dimensions** | Height `39 px @ 540×960` (`4.06%` frame height ≈ `78 px @ 1080×1920`); inter-line vertical gap `8 px @ 540×960` (`0.83%` ≈ `16 px @ 1080×1920`) | `pillPadXRatio: 0.55`, `pillPadYRatio: 0.34`, `lineGapRatio: 0.22` |
| **Corner Radius** | `3 px @ 540w` (`6 px @ 1080w`) subtle editorial corner rounding | `boxRadius: 6` |
| **Typography & Casing** | Bold geometric sans-serif (`700–800`), sentence-case (no forced ALL-CAPS), `~2–4` words / `~24–26` chars per line | `fontWeight: 800`, `uppercase: false`, `maxLines: 5`, `maxCharsPerLine: 26` |
| **Word Highlight Treatment** | Clean color shift (`#3323C4` indigo on `#FDFAF3` light pill, WCAG contrast `> 8:1`) with subtle `1.04×` micro-pop, zero fuzzy yellow outline halo | `highlightColor: "#3323C4"`, `outlineWidthPx: 0`, `popScale: 1.04` |

---

## 4. Scrims, Cards, Motion & Safe-Zone Compliance

- **Top & Bottom Gradient Scrims**:
  - **Top Scrim**: `0% → 18%` Y, `rgba(0, 0, 0, 0.48)` fading smoothly to `rgba(0, 0, 0, 0)` so top-left channel logo and `01`–`05` indicators remain readable over bright exterior skies (`#EFF6FB` in `frame_014`).
  - **Bottom Scrim**: `68% → 100%` Y, `rgba(0, 0, 0, 0)` fading to `rgba(0, 0, 0, 0.72)` anchoring lower-third subtitles and photo credits.
- **Ken Burns & Camera Motion**:
  - Subtle `1.00 → 1.07` (`+7%` scale delta across segment duration; `±3.5%` subtle pan; `0.8°` micro-tilt), matching the restrained editorial documentary stability observed across `frame_007`–`frame_012` and `frame_024`–`frame_027`.
  - Easing: `easeOutCubic` (`1 - (1 - t)^3`) for crisp, zero-overshoot entrances (`~0.28 s` transition window).
- **Card & Data-Graphic Tokens (`BigNumber`, `Quote`, `D3Chart`, `Whiteboard`, `LayeredIllustration`, `OfflineMap`)**:
  - Corner radius `8 px` (cards) / `6 px` (badges & pills) instead of soft rounded bubbles.
  - Stroke weights `1.5 px`–`2 px` (`rgba(255, 255, 255, 0.24)` / `#FF2944` highlight).
  - Compact drop shadow (`rgba(0, 0, 0, 0.32)`, `blur: 10 px`).
- **Mandatory P0-A Preservation Guardrails**:
  - Top-left channel branding (`/brand-logo.svg`) + top-row `01`–`05` story progress indicator remain locked inside `safeZone.top`.
  - Active media photo/video attribution remains **bottom-left strictly above subtitles** (`computeMediaAttributionLayout`), rather than rotated vertical edge text.
  - `"Reconstitution visuelle"` disclosure badge remains mandatory and visible inside `safeZone` whenever `provenance === "AI_RECONSTRUCTION"`.
