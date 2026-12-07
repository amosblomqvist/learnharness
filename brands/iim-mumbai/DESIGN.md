# DESIGN.md: IIM Mumbai, "Workshop"

The design spec for Study's `iim-mumbai` build, written 2026-12-07 from a reference
screenshot the owner supplied: a warm, sticker-like "creative workshop" chat app. It
replaces the earlier Pulse-inspired skin (kept in git history at `d860e73`).

| File | Role |
|---|---|
| `brand.json` | Palettes, fonts, radius, greeting, tagline, **badge**, **starters** |
| `skin.css` | Outlines, offset shadows, pills, card fills, the badge sticker, motion |
| `hero.svg` | The original owl-on-a-rainbow mascot shown on the empty home |
| `logo.svg` | The "IM" monogram tile (sidebar, favicon, desktop icon) |

Only `STUDY_BRAND=iim-mumbai` builds load any of this. The `study` and `northfield`
packs have no badge, starters, hero or skin, so they look exactly as before.

> **Provenance.** The layout and visual language follow the owner's reference
> screenshot. The mascot, doodles and all copy are original. Nothing is traced.

---

## 1. Character

A friendly workshop desk: warm beige paper, a slightly darker beige sidebar, thick ink
outlines and hard offset shadows on everything you can touch, one orange primary pill,
and a row of saturated "sticker" cards inviting the first move. Playful but tidy:
one mascot, two doodles, no motion beyond a press-and-lift.

## 2. Colour

### 2a. Palette tokens (`brand.json`)

| Token | Light | Dark | Notes |
|---|---|---|---|
| background | `#f3e9dc` beige | `#1c1814` espresso | the page |
| surface | `#fbf6ee` cream | `#26201a` | cards, dialogs, composer |
| border | `#d9c7b0` | `#4a3f34` | soft hairlines only |
| text | `#1f1a17` ink | `#f3e9dc` | |
| textMuted | `#6b5f55` | `#bfb2a3` | |
| accent | `#9e4514` burnt orange | `#ff9a52` | rings, emphasis text (fills use `--sk-orange`) |
| bold / italic | ink / muted | cream / muted | |
| code | `#9e4514` | `#ff9a52` | |
| error | `#b42318` | `#ff8a80` | |
| success | `#276b43` | `#7fd39a` | |
| warning | `#8a5a00` | `#f5c76a` | |

### 2b. Skin colours (`skin.css`)

| Variable | Light | Dark | Use |
|---|---|---|---|
| `--sk-outline` | `#1f1a17` | `#f3e9dc` | every raised outline and offset shadow |
| `--sk-sidebar` | `#ecdcc8` | `#221d18` | sidebar panel |
| `--sk-paper` / `--sk-field` | `#fbf6ee` / `#fffdf9` | `#26201a` / `#1f1a16` | cards / inputs |
| `--sk-orange` | `#f07a2a` | `#f08a45` | primary pill, send button, new teaching session |
| `--sk-yellow` `--sk-pink` `--sk-sky` `--sk-lavender` `--sk-green` | `#ffd21f` `#ff8fb8` `#7ec4d9` `#b39cf0` `#5fb878` | slightly softened | starter cards, badge, model/thinking pickers, plan/phase chips |
| `--sk-peach` | `#fbd3b0` | `#f0c49c` | **selected** (session row, filters, Teach/Practice) |

Text on every coloured fill is ink `#1f1a17`, in both modes.

### 2c. Contrast (WCAG 2.x)

| Pair | Ratio |
|---|---|
| ink on page / sidebar / cream | 14.4 / 12.8 / 16.0 |
| muted on page / sidebar | 5.2 / 4.6 |
| accent `#9e4514` on page / sidebar | 5.3 / 4.7 |
| success / error / warning on page | 5.4 / 5.5 / 4.9 |
| ink on orange / yellow / pink / sky / lavender / green / peach | 6.2 / 11.9 / 8.1 / 8.9 / 7.3 / 7.1 / 12.4 |
| dark: muted on page / surface; accent on page | 8.5 / 7.8; 8.4 |
| dark: ink on every softened fill | 6.9 to 10.8 |

The screenshot's bright orange is fill-only: as text on beige it would reach only about 2.6:1.

## 3. Typography

| Role | Family | Rules |
|---|---|---|
| Headings, `/command` titles | **Outfit** 600 | letter-spacing −0.01em, line-height 1.2; home heading 1.875 rem |
| Body and UI | **DM Sans** | the app's type ladder; buttons and pills at 600 |
| Code | **IBM Plex Mono** | unchanged |

## 4. Shape and depth

- **Outline:** `1.6px solid var(--sk-outline)` on raised and interactive things.
- **Shadow:** hard offset, no blur: `3px 3px 0` default, `2px 2px 0` small, `5px 5px 0` hover.
- **Radius:** tokens 6 / 12 / 18 / 24 (radius 12); skin sets `rounded-lg` 12,
  `rounded-xl` 14, `rounded-2xl` 18; pills 999; the badge 8.

## 5. Components

| Component | Treatment |
|---|---|
| Primary button, send | Orange pill, ink text, outline, shadow |
| Outline / secondary | Cream pill, outline, shadow |
| Sidebar | Beige `#ecdcc8` panel, ink right edge; "Teaching" is the orange "New chat" pill, "Practice" a cream pill |
| Segmented controls | Field-white pill track; selected item a peach pill with inset outline |
| Session row (selected) | Peach, 12 px radius, inset outline |
| Model / thinking pickers | Lavender / green badges (the screenshot's header chips) |
| Composer | Cream card, 18 px radius, outline, shadow |
| Learner message | Cream card, 14 px radius, outline, small shadow |
| Plan / phase chips | Lavender / green pills |
| Dialogs, menus | Cream, outline, offset shadow |

## 6. The empty home ("workshop" layout)

Rendered by `BrandHero` whenever the pack lists `starters`:

1. `hero.svg`: owl in a graduation cap on a pink-yellow-green-sky rainbow, cloud feet,
   a floating cloud and a yellow sparkle (132 px tall).
2. **Badge**: "Your study workshop", a pink sticker tilted −4°.
3. **Heading**: "What are we learning next?"
4. **Subline**: "Bring a topic, your notes, or an exam date. Your tutor will turn it into a clear next step."
5. **Starter grid** (3 columns, max 36 rem; with five cards the first spans two):

| Card | Colour | Icon | Mode | Draft placed in the box |
|---|---|---|---|---|
| `/teach-me` | yellow | graduation cap | teach | "Teach me a new topic:" |
| `/practice` | pink | dumbbell | practice | "Quiz me on what I've learned so far." |
| `/explain` | sky | lightbulb | teach | "Explain this concept simply, with an example:" |
| `/exam-prep` | lavender | calendar | teach | "Plan my revision for an exam. Subject: … Exam date: …" |
| `/from-my-notes` | green | file | teach | "Teach me from the notes I'm attaching." |

Each card is an ink-outlined fill with a white outlined icon tile, an Outfit `/command`
and a one-line description. Clicking dispatches `study:brand-starter`; the home composer
switches Teach/Practice, drafts the prompt with the caret at the end, and focuses. It
**never sends**.

## 7. Motion

Hover: lift 1 px, shadow 3 → 5 px. Press: sink 2 px, shadow 1 px.
`120ms cubic-bezier(.2, 0, 0, 1)`. Off under `prefers-reduced-motion`.

## 8. Pack schema used (generic)

`brand.json` gained two optional fields, and the hero may now be an SVG:

- `badge`: string, max 40, or null.
- `starters`: up to 6 of `{ command (slug ≤24), description (≤80), prompt (≤200),
  mode: teach|practice, icon, color }`. Icons: graduation-cap, dumbbell, lightbulb,
  calendar-check, file-text, book-open, sparkles, brain. Colours: yellow, pink, sky,
  lavender, green, orange.
- `hero.svg`: checked like the logo (no scripts or event handlers).

## 9. Maintenance

The skin hooks onto `data-slot`, `data-variant`, `data-testid`, `data-color`, `role` and a
few Tailwind combinations. If a component drops one, that piece quietly falls back to the
base look. Preview with `STUDY_BRAND=iim-mumbai npm run dev`.
