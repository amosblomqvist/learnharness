# Brand packs (college builds)

Study is sold to colleges as white-label builds. Each college gets one **brand
pack**, a folder under `brands/`, that controls the whole look of its build. The
pack is chosen when the app is built, and students cannot change it. Only the
reading font size stays adjustable in **Settings → Appearance**.

Three packs ship:

| Pack | Purpose |
|---|---|
| `study` | The base design, used when no pack is named. Warm academic: cream and ink in light mode, warm charcoal in dark mode; Fraunces, Source Sans 3 and JetBrains Mono. |
| `northfield` | A fictional demo college ("Northfield Institute of Technology") showing a full customization. It uses no real college marks. |
| `iim-mumbai` | IIM Mumbai. A "workshop" skin: warm beige paper, ink outlines with hard offset shadows, an orange primary pill, an original owl mascot and five coloured starter cards on the empty home; Outfit, DM Sans and IBM Plex Mono. Original monogram logo, no official marks. See `brands/iim-mumbai/DESIGN.md`. |

## Choosing a pack

| Command | Result |
|---|---|
| `npm run dev` / `npm run build` | The base `study` pack |
| `STUDY_BRAND=northfield npm run dev` | The `northfield` pack |
| `STUDY_BRAND=none npm run dev` | Branding off: the old theme picker returns (development only) |

On Windows PowerShell, run `$env:STUDY_BRAND = "northfield"` first.

`npm run brand:generate` turns the pack into generated files (see below). It runs
automatically before `dev`, `build`, `lint`, `typecheck` and `desktop:dev`.
`npm test` runs with branding off and then restores your selection.

## Pack folder

```
brands/<id>/
  brand.json           required, schema below
  logo.svg             required: sidebar logo, favicon and desktop icon
  hero.svg|webp|jpg|png optional welcome-banner image, at most 1 MB (an SVG may not contain scripts)
  skin.css             optional extra stylesheet for restyling a palette can't express
```

`skin.css` is appended after the generated palette, so it loads only in that pack's
build. It must be self-contained. `@import`, remote `url()` and script-like values fail
generation, so inline any images as `data:` URIs. Hook selectors onto stable attributes
(`data-slot`, `data-variant`, `data-testid`, `role`) rather than layout classes.

`brand.json`:

```json
{
  "id": "northfield",
  "college": "Northfield Institute of Technology",
  "domain": "study.northfield.ac.in",
  "greeting": "Welcome to Study, Northfield",
  "tagline": "Learn by doing.",
  "fonts": { "heading": "Libre Baskerville", "body": "Inter", "mono": "IBM Plex Mono" },
  "radius": 6,
  "palettes": {
    "light": { "background": "#f5f6f9", "surface": "#e9ecf3", "border": "#c9cfdc",
               "text": "#142036", "textMuted": "#5a6478", "accent": "#1f3a68",
               "bold": "#1f3a68", "italic": "#7a5a12", "code": "#8c3b1f",
               "error": "#b42318", "success": "#1f7a4d", "warning": "#9a6700" },
    "dark":  { "…": "the same 12 keys" }
  }
}
```

| Field | Rule |
|---|---|
| `id` | Lowercase slug that matches the folder name. `none` is reserved. |
| `college` | The full name, or `null` for the base pack. |
| `domain` | The host the build is served from, or `null`. Used as the site's base URL. |
| `greeting`, `tagline` | Text for the welcome banner. |
| `fonts` | Any [Google Fonts](https://fonts.google.com) family for `heading` (titles), `body` (interface and prose) and `mono` (code). A family `next/font` doesn't know fails the build. |
| `radius` | Base corner radius in px, from 0 to 24. Small corners are half of it, large are 1.5×, extra-large are 2×. |
| `palettes` | `light` and `dark`, each with the 12 colors described in [themes.md](themes.md#theme-files). |
| `badge` | Optional. A short label (max 40) shown above the greeting, or `null`. |
| `starters` | Optional. Up to 6 home cards, each `{ "command", "description", "prompt", "mode": "teach" or "practice", "icon", "color" }`. Clicking one switches the home's mode and puts `prompt` in the topic box without sending it. Icons: `graduation-cap`, `dumbbell`, `lightbulb`, `calendar-check`, `file-text`, `book-open`, `sparkles`, `brain`. Colors: `yellow`, `pink`, `sky`, `lavender`, `green`, `orange` (a `skin.css` gives them their fills). With starters, the welcome banner switches to the workshop layout: hero art on top, then badge, greeting, tagline and the cards. |

The app follows the operating system's light or dark setting. The desktop window
follows it too.

## Where the pack shows

- **Name:** the tab and window title is always "Study".
- **Logo:** the sidebar home link, the favicon (`app/icon.svg`) and the desktop app icon.
- **Welcome banner:** shown in place of the empty knowledge-graph placeholder until
  the graph has its first node. It contains the logo, greeting, tagline, the
  optional hero image and the first-step hint.
- **Colors, fonts and corners:** the whole interface.
- **Skin:** if the pack has a `skin.css`, whatever it restyles.

## Tools

| Command | What it does |
|---|---|
| `npm run brand:new -- <id> "<College name>"` | Copies the base pack into `brands/<id>/` |
| `npm run brand:validate [-- <id>]` | Checks every pack, or one: schema, logo, fonts and image size |
| `http://localhost:3000/dev/brands` | Preview gallery of every pack in light and dark (development only) |

The `new-college-brand` skill (`skills/new-college-brand/SKILL.md`) walks through
onboarding a college end to end.

## Generated files

These files are rewritten on every generation. They are gitignored, so don't edit them.

| File | Contents |
|---|---|
| `src/core/brand-active.generated.ts` | `ACTIVE_BRAND`, the pack (or `null`) |
| `app/brand/fonts.generated.ts` | `next/font/google` loaders for the pack's fonts |
| `app/brand/brand.generated.css` | Both palettes, the font roles, the radius ladder and the pack's `skin.css` |
| `app/icon.svg`, `public/brand/` | Favicon, logo and hero image |
| `electron/brand.generated.cjs` | The desktop shell's name and background colors |
| `build/brand/` | Desktop icons (`icon-1024.png`, `icon.png`, `icon.ico`) |

## Desktop app

Every desktop build is named "Study". The first time it starts, it copies the old
`LearnHarness` data folder (or `LearnHarness-dev` in development) into the new
`Study` folder, as long as the new folder has no data yet. The old folder is left
untouched. A marker file, `.migrated-from-learnharness`, stops the copy from
running twice.
