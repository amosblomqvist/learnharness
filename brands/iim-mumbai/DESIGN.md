# DESIGN.md: IIM Mumbai, "Pulse structure, calmer"

The design spec for Study's `iim-mumbai` build. Written from scratch on 2026-12-07 from
a study of [pulse.iimmumbai.in](https://pulse.iimmumbai.in/), then tuned to be calmer for
a study tool that people sit in for hours.

| File | Role |
|---|---|
| `brand.json` | Palettes (12 tokens per mode), fonts, radius, greeting, tagline |
| `skin.css` | Everything a palette can't say: outlines, offset shadows, pills, selected states, home artwork, motion |
| `logo.svg` | The original "IM" monogram tile |

Only `STUDY_BRAND=iim-mumbai` builds load any of this. `scripts/brand/generate.mjs`
appends `skin.css` after the generated palette tokens, so the `study` and
`northfield` packs are untouched.

> **Provenance.** Pulse is a student project (its footer: made by a B.S. 2026-30 student,
> not an official IIM Mumbai service). This spec borrows its **design language** only:
> palette relationships, Google Fonts, the outline-and-offset-shadow rule, pill shapes
> and pastel highlights. Its wordmark, robot mascot, glossy 3D ribbon, copy and
> screenshots are **not** used. The wave and doodles here are original SVG.

---

## 1. How the source was studied

| Method | What it gave |
|---|---|
| Screen recording of the live page (light and dark), run through `/watch` (24 frames, 46 s) | Hero layout, marquee, stat tiles, feature cards, footer, both themes |
| Full-page screenshots via Chrome DevTools | Section order and spacing at 1440 px |
| Computed styles and CSS custom properties (earlier capture, same day) | Exact hexes, font stacks, radii, shadow values |

## 2. Character

Pulse feels like **a desk covered in cut-paper stickers**: a pale-sky page, thick navy
outlines on everything raised, hard offset shadows with no blur, chunky rounded display
type, pill buttons and pastel chips.

It's also busy: a giant wordmark, floating stickers over the copy, a marquee, doodles
and about six typefaces.

Study keeps the **structure** and drops the **noise**:

| Kept | Dropped |
|---|---|
| 1.6 px ink outlines, hard 3 px offset shadows | Floating sticker chips over content |
| Pill buttons and chips | Scrolling marquee band |
| Pastel highlights (yellow = selected) | Giant condensed wordmark |
| Bagel Fat One headings, Atkinson body | Anton, Caveat and DM Serif (6 fonts down to 3) |
| Sky page with cream cards | Spring and wiggle animations |
| One static wave with two doodles, home only | Doodles and decorations on every screen |

## 3. Colour

### 3a. Palette tokens (`brand.json`)

| Token | Light | Dark | Notes |
|---|---|---|---|
| background | `#dceeff` sky | `#10121c` navy | the page |
| surface | `#fbf8f1` cream | `#1b1e2e` | cards, sidebar, composer, dialogs |
| border | `#9db6d3` | `#3a3f5c` | soft hairlines only, never the ink outline |
| text | `#151b31` ink | `#f3efe4` cream | |
| textMuted | `#4b5068` | `#b9bccc` | |
| accent | `#b8242c` coral | `#ff7a7a` | rings, emphasis |
| bold | `#151b31` | `#f3efe4` | |
| italic | `#4b5068` | `#b9bccc` | |
| code | `#b8242c` | `#ff7a7a` | |
| error | `#a3202a` | `#ff9a9a` | |
| success | `#0b7a50` | `#5fd4a4` | |
| warning | `#855600` | `#f5d886` | |

### 3b. Skin colours (`skin.css`)

| Variable | Light | Dark | Use |
|---|---|---|---|
| `--sk-outline` | `#151b31` | `#f3efe4` | every raised outline and offset shadow |
| `--sk-paper` | `#fbf8f1` | `#1b1e2e` | cards, sidebar, composer, hero card |
| `--sk-field` | `#ffffff` | `#151826` | inputs, segmented controls |
| `--sk-primary-bg` / `-fg` | ink / cream | yellow / ink | the main action |
| `--sk-yellow` | `#fedf89` | `#f5d886` | **selected** (session row, filter, mode) and "new teaching session" |
| `--sk-lilac` | `#e2d6ff` | `#d9cdfb` | plan and phase chips |
| `--sk-pink`, `--sk-mint`, `--sk-sky` | `#ffc4e8`, `#a8ecd3`, `#bfe3ff` | lighter tints | reserved for doodles and future badges |
| Wave blues | `#2f7fe0` `#4da2ff` `#a9d4ff` | the same, under a 55 % navy veil | home wave |

Pastels are for highlights only. Body copy never sits on a pastel unless it's ink text.

### 3c. Contrast (WCAG 2.x)

| Pair | Ratio |
|---|---|
| ink on sky / cream | 14.4 / 16.1 |
| muted on sky / cream | 6.7 / 7.5 |
| coral `#b8242c` on sky / cream | 5.3 / 6.0 |
| success on sky / cream | 4.5 / 5.1 |
| warning `#855600` on sky / cream | 5.3 / 6.0 |
| ink on yellow / mint / pink / lilac | 13.1 / 12.7 / 11.6 / 12.4 |
| dark: coral on navy, muted on surface | 7.4, 8.8 |
| dark: success / warning on navy, error on surface | 10.2 / 13.4, 8.1 |

The coral is darker than Pulse's `#d6343c` because Pulse's red only reaches about 4.3:1
on the sky page.

## 4. Typography

| Role | Family | Rules |
|---|---|---|
| Headings (`font-title`) | **Bagel Fat One** 400 | one weight only, so never synthesise bold; line-height 1.15; letter-spacing 0 |
| Body and UI | **Atkinson Hyperlegible** 400/700 | the app's existing type ladder; buttons and pills at 700 |
| Code and maths | **IBM Plex Mono** | unchanged sizes |

The home greeting is set at 2.25 rem with a hand-drawn coral squiggle under its second
line. This is the only decorative type treatment.

## 5. Shape and depth

- **Outline:** `1.6px solid var(--sk-outline)` on anything raised or interactive:
  cards, dialogs, menus, popovers, inputs, buttons, chips, the composer and the sidebar edge.
- **Shadow:** a hard offset with no blur. `3px 3px 0` is the default, `2px 2px 0` is for
  small pills, and `5px 5px 0` is the hover lift. In dark mode the shadow is cream.
- **Radius:** 6 / 12 / 18 / 24 px tokens (radius 12). The skin also sets
  `rounded-lg` 14, `rounded-xl` 20, `rounded-2xl` 24, and 999 for buttons, chips,
  search and segmented controls.
- **Hairlines** (`border` token) stay soft. Ink is reserved for raised things, so
  long screens don't turn into a grid of black boxes.

## 6. Components

| Component | Treatment |
|---|---|
| Primary button (`data-variant=default`, send) | Pill, ink fill with cream text (dark: yellow with ink), outline, 3 px shadow |
| Outline / secondary button | Pill, cream fill, outline, 3 px shadow |
| Ghost / link button | Pill shape, unchanged colours (stays quiet) |
| Header pills (Chains, Extract files, model pickers) | Ink outline, 2 px shadow |
| Inputs | White field, ink outline, fully round (textarea 14 px) |
| Composer | Cream card, 24 px radius, outline, 3 px shadow; round send button |
| Sidebar | Cream panel, ink right edge; "Teaching" is a yellow pill, "Practice" a white pill |
| Segmented controls (session filter, Teach/Practice) | White pill track; the selected item is a yellow pill with an inset outline |
| Session row (selected) | Yellow sticker, 14 px radius, inset outline |
| Learner message | Cream card, 20 px radius, outline, 2 px shadow |
| Plan and phase chips | Lilac pill, outline |
| Dialogs, menus, popovers | Cream (dialogs) or card fill, outline, 3–4 px offset shadow |
| Home hero card | Cream card, 24 px radius, outline, shadow, star doodle top-left, spark top-right |

## 7. Home artwork

- **Wave:** one original SVG band (78 px stroke, blue gradient, a 10 px light highlight
  line) sweeping across the main column behind the hero card. It's static, stretched to
  the viewport, and inlined as a data URI.
- **Doodles:** a yellow star and a pink spark, both ink-outlined, pinned to the hero
  card's top corners.
- Shown only while the home hero is on screen. Chat, settings and dialogs stay plain.

## 8. Motion

| Interaction | Motion |
|---|---|
| Hover on buttons and sidebar actions | Lift 1 px up-left, shadow 3 → 5 px |
| Press | Sink 2 px down-right, shadow 1 px |
| Timing | `120ms cubic-bezier(.2, 0, 0, 1)` |
| Reduced motion | All transforms and transitions off |

No marquee, no floating, no spring overshoot, no scroll reveal.

## 9. Layout

The app's own layout is unchanged: sidebar, full-bleed main column, floating header
pills and the bottom composer. The redesign is a skin, not a new information
architecture.

## 10. Maintenance

- Selectors hook onto stable attributes (`data-slot`, `data-variant`, `data-testid`,
  `role`) and a small set of Tailwind utilities (`bg-card.border`, `rounded-full.border`,
  `shadow-lg`). If a component drops one of these, the skin quietly stops styling it.
  Nothing breaks.
- The generator rejects a skin with `@import`, remote `url()` or script-like content.
  Assets must be inline data URIs.
- To preview: `STUDY_BRAND=iim-mumbai npm run dev`.
