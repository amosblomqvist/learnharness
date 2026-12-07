# DESIGN.md: the `iim-mumbai` brand pack

Sections 1–8 describe the source design, Pulse (pulse.iimmumbai.in), as reverse-engineered.
Section 9 records how the `iim-mumbai` pack translates it into a calmer, minimal Study theme.

Captured 2026-12-07 from the public landing page only (no sign-in).

| Source | What it gave |
|---|---|
| REA `capture_browser_scenario`, evidence `ev_517d9d9db635fcb46101ed2ba1e5640e38debe70a1d0719a0fe4c662e6256087` | 1440×900 light-mode screenshot, DOM, accessibility tree. Network events were incomplete (capture ended before all requests finished). |
| Chrome DevTools, computed styles + stylesheet custom properties | Every `--token` on `:root`, `:root[data-theme="dark"]` and `body.desk`; frequency tallies of colour, radius, shadow, font family and size. |
| Screenshots | Hero in light mode; full page and feature grid in dark mode (OS preference). Working captures, not committed. |

> **Provenance.** The footer says *"Made by Harsh, B.S. 2026-30. Not an official IIM
> Mumbai service."* This is a student project's design language, **not** IIM Mumbai's
> institutional brand. Its wordmark, mascot, ribbon artwork and copy belong to that
> project and are not reused. Only general design language (palette relationships,
> Google Fonts, shape and shadow rules) is in scope.

---

## 1. Character

Playful "sticker desk": a pale-sky hero with a glossy 3D blue ribbon, a giant condensed
wordmark, floating pill stickers (a timetable slot, a formula, points, a due-time),
hand-drawn doodles (star, bolt, triangle, circle, a handwritten "your Moodle login"
note with an arrow), a scrolling marquee band, and pastel feature cards. Everything has
a thick ink outline and a hard offset shadow, like cut paper. The tone is gamified
(XP, streaks, points) and loud.

What makes it feel busy: about seven fonts and voices at once, five pastel fills used
side by side, constant motion (marquee, floating stickers), giant display type, and
decorations stacked over content.

## 2. Colour tokens

Two token layers exist. `:root` is the calmer **app** layer; `body.desk` is the louder
**landing/desk** layer that overrides it.

### 2a. App layer (`:root`), calm

| Token | Light | Dark | Role |
|---|---|---|---|
| `--paper` | `#edf0f4` | `#0f1526` | page background |
| `--card` | `#ffffff` | `#172038` | raised surface |
| `--ink` | `#18233f` | `#e6eaf2` | text, outlines |
| `--ink-2` | `#4a5677` | `#a5afc6` | secondary text |
| `--rule` | `#cbd3df` | `#2b3656` | hairlines |
| `--rule-strong` | `#76839c` | `#6f80ad` | strong borders |
| `--hi` | `#ffe14d` | `#e8c93a` | highlight (yellow) |
| `--hi-ink` | `#18233f` | `#18233f` | text on highlight |
| `--alert` | `#d93b41` | `#ff6b70` | error / urgency |
| `--drop` | `#1f7f79` | `#4cc2b9` | success / "new" (teal) |
| `--focus` | `#18233f` | `#e8c93a` | focus ring |
| `--glass` | `rgb(237 240 244 / .72)` | `rgb(15 21 38 / .72)` | translucent bars |

Shadows (app layer) are soft and layered:
`--shadow-1: 0 1px 2px rgb(24 35 63/.05), 0 6px 16px -10px rgb(24 35 63/.18)`
`--shadow-2: 0 2px 4px rgb(24 35 63/.06), 0 14px 28px -14px rgb(24 35 63/.25)`

### 2b. Desk layer (`body.desk`), loud

| Token | Light | Dark |
|---|---|---|
| `--paper` | `#fbf8f1` (warm cream) | `#10121c` |
| `--card` | `#ffffff` | `#1b1e2e` |
| `--ink` / `--text` | `#151b31` | `#f3efe4` |
| `--ink-2` | `#4b5068` | `#b9bccc` |
| `--rule` | `#e3ddcf` | `#2c3046` |
| `--sky` (hero) | `#dceeff` | `#b5dcfb` |
| `--alert` | `#d6343c` | `#ff7a7a` |
| `--hl` (emphasis word) | `#e0434a` | coral |
| `--drop` | `#0b7a50` | `#5fd4a4` |
| Pastels: `--pink` `--yellow` `--cyan` `--mint` `--lilac` | `#ffc4e8` `#fedf89` `#bfe3ff` `#a8ecd3` `#e2d6ff` | `#f7bfe2` `#f5d886` `#b5dcfb` `#a6e8d0` `#d9cdfb` |
| Ribbon blues | `#2f7fe0` `#4da2ff` `#a9d4ff` | (same) |

Desk shadows are **hard offset, no blur**: `3px 3px 0 var(--ink)`, `4px 4px 0`, and a
hover "lift" of `5px 5px 0`. In dark mode the offset colour flips to cream `#f3efe4`.

Observed usage (dark, landing): text `#151b31` ×96, borders `#151b31` ×98; the cream
`#f3efe4` offset shadow ×14.

## 3. Typography

Loaded from Google Fonts in one request: Atkinson Hyperlegible 400/700, IBM Plex Mono
400/500/700, Bagel Fat One, Anton, Caveat 600, DM Serif Display (regular and italic).

| Role | Family | Observed use |
|---|---|---|
| Body / UI | **Atkinson Hyperlegible** | ×118 elements; 16px / 24px line-height; buttons 16px/700 |
| Display headings | **Bagel Fat One** | h2 35.2px, h3 20px, hero sub-line 38.4px; tight 1.1 line-height |
| Wordmark / marquee | **Anton** (uppercase) | h1 373.5px, line-height 0.8, letter-spacing −1% |
| Handwritten notes | **Caveat** 600 | margin annotations |
| Serif accent | **DM Serif Display** | declared, used inside the app |
| Mono / formulas | **IBM Plex Mono** | formula chips, code |

Common sizes: 16, 15.2, 13.6, 24, 20, 12.8, 38.4, 57.6px (roughly a 0.85/1/1.25/1.5/2.4/3.6 rem ladder).

## 4. Shape, borders, depth

- **Radius:** large and soft. Cards 18–22px (most common), panels 24–26px, chips and
  buttons fully round (999px), small controls 12px.
- **Borders:** 1.6px solid ink on nearly every card, chip and button.
- **Depth:** hard offset shadow (desk) or soft two-layer shadow (app). Never both on one element.

## 5. Components

| Component | Spec |
|---|---|
| Primary button | Pill (999px), ink fill `#151b31`, cream text, 16px/700, padding 9×18, 1.6px ink border, 3px offset shadow. Dark variant: yellow `#fedf89` fill, ink text. |
| Sticker chip | Pill, pastel fill, 1.6px ink border, 3px offset shadow, bold 14–15px text. |
| Feature card | 22px radius, pastel fill (mint/pink/cyan/yellow/lilac/white), 1.6px ink border, 3px offset shadow, padding 14×16, Bagel heading 20px, 16/24 body. |
| Stat tile | 20px radius, dark or pastel fill, giant Anton number (~57px), label 14.4px/700. |
| Info panel | 26px radius, dark navy fill, Bagel h2 in cream, yellow pill button. |
| Marquee band | Full-width ink strip, Anton uppercase in cream, yellow diamond separators, scrolls continuously. |
| Footer card | Rounded 24px dark card with an ECG "pulse" line breaking its top border. |

## 6. Motion

- `--press: 120ms cubic-bezier(.2, 0, 0, 1)`: button press.
- `--spring: cubic-bezier(.34, 1.56, .64, 1)`: overshoot pop for stickers and toasts.
- Hover: shadow grows 3→5px with a small translate (lift).
- Scroll-reveal: sections stay hidden until scrolled into view (the full-page capture
  shows them blank).
- Marquee: continuous horizontal scroll.

## 7. Layout

Max content width about 1440px with 60px side gutters. The hero is two-layered (wordmark
behind, stickers and copy in front). The features block pairs a left info panel with a
two-column card grid. A theme switch (Auto / Light / Dark) sits in the footer, and the
site follows the OS by default.

---

## 8. Mapping onto a Study brand pack (`brands/<id>/brand.json`)

A brand pack controls only: 3 fonts (heading/body/mono), one radius, 12 colours per mode,
logo, greeting, tagline and an optional hero image. Stickers, marquees, offset shadows,
pastel card fills and doodles **cannot** be expressed in a pack, so a pack derived from
Pulse is minimal by construction unless the app's components are changed.

Candidate source values for each pack slot (to be decided, nothing chosen yet):

| Pack slot | Candidate Pulse source |
|---|---|
| `background` | `--paper` (app `#edf0f4` cool, or desk `#fbf8f1` warm) |
| `surface` | `--card` / a step between paper and card |
| `border` | `--rule` |
| `text` / `textMuted` | `--ink` / `--ink-2` |
| `accent` | ink navy `#18233f`, ribbon blue `#2f7fe0`, or yellow `--hi` |
| `bold` / `italic` / `code` | ink, `--hl` red, teal `--drop`, or plex-mono ink |
| `error` / `success` / `warning` | `--alert` / `--drop` / `--hi`-derived amber |
| `fonts.heading` | Bagel Fat One (loud), DM Serif Display (calm), or Atkinson 700 |
| `fonts.body` | Atkinson Hyperlegible |
| `fonts.mono` | IBM Plex Mono |
| `radius` | 12–22px observed (pack max is 24) |

---

## 9. The `iim-mumbai` pack: decisions (approved 2026-12-07)

Goal: carry Pulse's palette and type into Study while staying minimal and calm.

**Scope: pack only.** `brand.json`, `logo.svg` and this file. No component or CSS
changes, so none of Pulse's stickers, marquee, hard offset shadows, pastel card fills,
doodles or motion are carried over. They are the main sources of Pulse's busyness, and
leaving them out is what makes the result minimal.

| Decision | Choice | Pulse source |
|---|---|---|
| Paper | Warm cream | `body.desk` paper/card/rule/ink |
| Accent | Coral red `#cf2f37` / dark `#ff7a7a` | `--alert` / `--hl` emphasis red |
| Error | Deeper crimson `#a3202a` / dark `#ff9a9a`, kept distinct from the accent | derived |
| Prose emphasis | Mostly ink: bold = ink, italic = muted ink, code = coral | `--ink`, `--ink-2` |
| Success / warning | `#0b7a50` / `#9a6400`; dark `#5fd4a4` / `#f5d886` | `--drop`; amber derived from `--yellow` |
| Heading font | DM Serif Display (Pulse's calm serif, not Bagel Fat One) | `--serif` |
| Body / mono | Atkinson Hyperlegible / IBM Plex Mono | `--body` / `--mono` |
| Radius | 12 (small 6, large 18, extra-large 24) | cards 18–22px |
| Logo | Original "IM" serif monogram: cream on coral, thin navy outline. No official marks. | none |
| Hero image | None | none |
| Welcome text | "Welcome to Study, IIM Mumbai" / "Learn at your own pace. Your tutor remembers what you know." | none |
| Domain | `null` until a real host exists | none |

Final palettes:

| Key | Light | Dark |
|---|---|---|
| background | `#fbf8f1` | `#10121c` |
| surface | `#ffffff` | `#1b1e2e` |
| border | `#e3ddcf` | `#2c3046` |
| text | `#151b31` | `#f3efe4` |
| textMuted | `#4b5068` | `#b9bccc` |
| accent | `#cf2f37` | `#ff7a7a` |
| bold | `#151b31` | `#f3efe4` |
| italic | `#4b5068` | `#b9bccc` |
| code | `#cf2f37` | `#ff7a7a` |
| error | `#a3202a` | `#ff9a9a` |
| success | `#0b7a50` | `#5fd4a4` |
| warning | `#9a6400` | `#f5d886` |

Light-mode coral is `#cf2f37`, a touch darker than Pulse's `#d6343c`, so it clears WCAG AA (4.5:1) on both the cream page (4.81:1) and the white surface (5.1:1), and cream text on a coral fill also reaches 4.81:1.
