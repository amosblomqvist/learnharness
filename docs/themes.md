# Themes

A theme owns the whole look of the app. **Settings → Appearance** picks it and edits it.
LearnHarness ships fifteen presets: Default (the original dark palette), Catppuccin
Latte, Frappé, Macchiato and Mocha, Rosé Pine and Rosé Pine Dawn, Gruvbox Dark, Ivory, Pastel, NvChad Onedark, Brutalist and Brutalist Light (the `brutalist` style), and Liquid Glass and Liquid Glass Dark (the `glass` style).

A theme holds:

- a name, and whether it is dark or light (`mode`)
- twelve colors (see the [table](#colors))
- a style (see [Styles](#styles))
- a reading font and an interface font
- the heading weight, and whether session names use the serif face
- `basedOn`, the preset it was copied from, or `null`

The settings record keeps only personal choices in `appearance`: the active theme id
(`theme`), reading font size, code ligatures, transcript width, adaptive questions,
the compact session list and which blocks start expanded. Switching themes changes
the whole look and leaves these alone.

The native window background follows the theme's background; native control symbols
choose a contrasting ink. Mermaid diagrams follow the theme's light/dark mode.
Inline widgets take the active theme's colors and fonts as fixed tokens and are
never color-inverted; see [inline widgets](architecture.md#inline-widgets). Demo
cards from older chats keep their previous rendering.
Generated figures keep their own colors and existing inversion controls. Plugins
that use the app's CSS tokens inherit them; plugin-specific palettes and artwork
are not rewritten.

## Editing a theme

Every field under the theme grid edits the active theme: the twelve colors, dark
mode, the reading and interface fonts, the heading weight (100 to 900) and serif
session names. Each change saves at once; hex fields save on blur or Enter.

Presets never change. The first edit of a preset saves a copy named
"<Preset> (custom)" with the edit applied and selects it. If that name is taken, the
copy becomes "<Preset> (custom) 2", then 3 and so on. Further edits go to the copy.
Editing the preset again later makes another copy.

A custom theme is edited in place. It shows a **Name** field; renaming changes the
name only, the id (and file name) stays.

When a custom theme has a `basedOn` preset, each color that differs from the
preset shows a reset button, and **Reset all** restores every field that differs.
Themes without `basedOn` (imported files) have no reset.

Deleting a custom theme (the trash button on its card) removes its file. If it was
the active theme, the app selects its `basedOn` preset, or Default when it has none.

The `line` color (`border`) accepts a hex or `auto`. Empty or `auto` means the text
color at 12%, the look every preset uses.

## Theme files

**Export JSON** downloads the active theme as a format 2 file, without `id` and `builtin`.
Importing it back reproduces what is on screen. **Import JSON** saves the file as a
new custom theme and leaves the active theme alone. A format 2 file:

```json
{
	"format": 2,
	"name": "My Theme",
	"mode": "dark",
	"colors": {
		"background": "#1e1e2e",
		"surface": "#313244",
		"border": "auto",
		"text": "#cdd6f4",
		"textMuted": "#a6adc8",
		"accent": "#cba6f7",
		"bold": "#b4befe",
		"italic": "#f5c2e7",
		"code": "#fab387",
		"error": "#f38ba8",
		"success": "#a6e3a1",
		"warning": "#f9e2af"
	},
	"style": "default",
	"fonts": { "ui": null, "reading": "Iowan Old Style" },
	"headingWeight": 700,
	"sessionNameSerif": true,
	"basedOn": "catppuccin-mocha"
}
```

Every key is required. Colors are `#rgb` or `#rrggbb` hex; `border` may also be
`"auto"`. A font is a family name, or `null` for the style's default.
`headingWeight` is an integer from 100 to 900. `basedOn` is a theme id or `null`.
Unknown keys are dropped. A file with a missing or invalid key is refused, and the
error names the key. A file with a `format` newer than 2 is refused with a message
to update the app.

A file without `format` is format 1 (older exports: `name`, `mode` and the twelve
colors). It still imports and reads, upgraded on the way in: style `default`, both
fonts `null`, heading weight 900, serif session names, `basedOn: null`. Its `border`
becomes `"auto"`, because format 1 painted lines only from a user override. A
format 1 file with `"borderOverride": true` keeps its border hex as the line color.

Older app versions cannot read format 2 files (a border `"auto"`, a style, a font
or a heading weight they do not know). They show Default for such a theme. The file
is not lost: it stays on disk, and a newer app reads it again.

### Colors

| Key | Where it shows |
|---|---|
| `background` | Page background |
| `surface` | Cards, popovers, inputs; hover states derive from it |
| `border` | Borders and input outlines; `"auto"` = the text color at 12% |
| `text` | Body text |
| `textMuted` | Secondary text and hints |
| `accent` | Focus rings, toggles, the selected theme card |
| `bold` | **Bold** text in lessons |
| `italic` | *Italic* text in lessons |
| `code` | Inline `code` in lessons |
| `error` | Errors, wrong answers, destructive actions |
| `success` | Correct answers, connected states |
| `warning` | Warnings and partial states |

## Where custom themes live

Custom themes are saved as `<id>.json` in the `themes/` folder of the app data
directory (`data/themes/` in a development checkout, or under Electron `userData`
in the desktop app). The id is a slug of the name; a name that collides with an
existing theme gets a `-2`, `-3`… suffix. Preset ids are reserved.

If the selected file is removed or becomes invalid outside the app, the UI falls
back to Default; the next appearance save also repairs the saved selection, so
other appearance edits keep working.

## Theme API

`GET /api/themes` lists the presets, then the custom themes. `POST /api/themes`
imports a file and returns `201 { theme }`. `PATCH /api/themes/[id]` edits a theme
and `DELETE /api/themes/[id]` removes a custom one, returning `{ theme, active }`.
Route headers in `app/api/themes/` have the details.

A PATCH body sets each key it carries: `name`, `mode`, `style`, `colors` (any subset
of the twelve), `fonts` (`ui`, `reading`), `headingWeight`, `sessionNameSerif`. A
`reset` list names fields to restore from the `basedOn` preset, for example
`{ "reset": ["colors.accent", "fonts.ui"] }`. A field cannot be set and reset in
one body. `null` only ever means "the style's font", never "reset". The merged
theme goes through the import validator, so an edit cannot store what an import
would refuse (400 naming the field, nothing written).

A custom id is edited in place: `200 { theme, created: false }`. A preset id makes
a new copy, selects it in the settings record and returns
`201 { theme, created: true }`; later edits must target the copy's id.
[`src/core/theme-patch.ts`](../src/core/theme-patch.ts) has the full encoding.

## Settings v2 migration

Before settings version 2, `appearance` held look overrides on top of the active
theme: `background`, `colors.*`, `mdRendering` bold/italic colors and heading
weight, `fontFamily`, `sessionNameSerif` and `style`. Version 2 removes them. A v1
record whose overrides change what renders gets a copy of its active theme with the
overrides applied, named "<Active> (custom)", and that copy becomes the active theme. What
renders does not change. Any other record only loses the keys.

The copy's `basedOn` is the active preset, so Reset restores the preset the user
started from. When the active theme was already custom, the copy keeps that theme's
`basedOn`.

If a custom theme already holds the copy's id ("gruvbox-dark-custom") with the same
`basedOn`, the migration selects it as it is and drops the incoming overrides, so
edits made since win (an older device syncing legacy keys, or a crash between the
two writes). Only a file with that id and a different `basedOn` pushes the copy to
the next suffix ("... (custom) 2").

Deleting a copy that still lives only in memory first writes it (like a theme
edit), then deletes the file and falls back to `basedOn`. A save that selects another
theme does not write the pending copy.

Reading the record never writes. A read returns the v2 view, and serves the copy
from memory until its file exists. The first settings save (or theme edit) writes
the theme file, then the record with version 2. A crash between the two leaves an
identical file, which the next run reuses instead of making a duplicate. If the
theme file cannot be written, that save keeps the v1 look keys and theme id on
disk, and the next read tries again. The code is in
[`src/core/theme-migration.ts`](../src/core/theme-migration.ts) and
`src/store/settings.ts`.

A settings PUT that carries the legacy look keys (an old client still sending
`background`, `colors` or the other v1 look keys) ignores them. The active theme and
its look do not change; only the personal settings in the PUT are saved.

The desktop shell reads the window background from disk before it creates a window. It reads
format 1 and 2 theme files (including `"auto"` borders), and for a v1 record still
honours the legacy `appearance.background` override
([`electron/appearance-chrome.cjs`](../electron/appearance-chrome.cjs)).

## Styles

A style sets the shape of the UI: radii, border width, shadows, blur, motion and default fonts. A theme names its style in the `style` field, next to its colors. An absent or unknown id resolves to `default`. Styles live in [`src/core/theme-styles.ts`](../src/core/theme-styles.ts) (`THEME_STYLE_IDS`, `THEME_STYLES`). Styles: `default`; `brutalist` (square, monochrome mono type, 1px borders, no shadows; structural rules in [`app/brutalist.css`](../app/brutalist.css), its active states and ASCII feed are described below); and `glass` (Apple Liquid Glass: translucent surfaces, specular rims, large radii and soft shadows; [`app/glass.css`](../app/glass.css)).

**Glass refraction.** On Chromium (so Electron) every glass surface but the sidebar, scrim, dock and edge bends the content behind its edges like a convex lens. Each surface gets a displacement map for its own shape: [`src/core/glass-refraction.ts`](../src/core/glass-refraction.ts) computes it from the width, height and corner radius (a rounded rectangle, so a pill bends along its round ends and a panel along its corners), with a squircle bezel and Snell refraction (index 1.5). The bezel is half the short side, at most `GLASS_BEZEL_PX`, and the displacement scale shrinks with it, so a small pill bends as gently as a panel. [`components/glass-refraction.tsx`](../components/glass-refraction.tsx), rendered from `app/layout.tsx`, finds the surfaces as they mount, measures them with a ResizeObserver (sizes snap to `GLASS_LENS_STEP_PX`, so a resizing panel does not rebuild its map every frame), paints each map on a canvas, renders one SVG filter per shape and points the element at it through `--lh-glass-lens`. `app/glass.css` writes `backdrop-filter: var(--lh-glass-lens,) blur(…)` on the elements themselves, since a `:root` variable would resolve the lens on `<html>`. The same filter lays a specular highlight over the bent backdrop: `glassHighlightPixels` lights a thin band (`GLASS_SPECULAR_PX`) only where the edge faces the top-left light (`GLASS_LIGHT`), fading to nothing a quarter turn away, so it is a partial arc and never an outline. Its strength per theme is the `flood-opacity` of `.lh-glass-specular` in `app/glass.css` (0.85 light, 0.35 dark). There is no colour dispersion and no saturation boost. The scrim stays a plain blur. Only Chromium accepts a filter reference in `backdrop-filter`: the component sets `data-refract` on `<html>` when `navigator.userAgentData` reports Chromium, and only then does `app/glass.css` use the lens. Firefox and Safari keep the plain blur. `prefers-reduced-transparency` and the `@supports` fallback still win. Refraction needs sharp content behind the glass, so the refract variant uses a lighter blur and fill than the plain one. Tune `GLASS_REFRACT_SCALE`, `GLASS_BEZEL_PX` and the profile in the core module.

**Brutalist active states and ASCII feed.** [`app/brutalist.css`](../app/brutalist.css) draws flat surfaces: in-flow tiles (`.lh-surface-subtle`) are a `--card` fill with no frame, a focused `.lh-field` or chat composer (`[data-attachment-composer]`) gets a solid 2px frame, and active states are inverted (selected rows, tabs and segments with `bg-accent`, checked radio cards and selected tabs become a `--foreground` block with `--background` text). Section headings that carry the style-neutral `lh-section-label` class (sidebar list headers, Settings group labels) get uppercase type and a bar on the left. [`components/ascii-video.tsx`](../components/ascii-video.tsx) mounts only while the style is active: a WebGL2 canvas behind the page that draws a procedural feed as glyphs from `ASCII_RAMP` in [`src/core/ascii.ts`](../src/core/ascii.ts), with 4×4 Bayer dithering (`bayerMatrix` in [`src/core/dither.ts`](../src/core/dither.ts)) between neighbouring glyphs. The feed reacts to input: the pointer leaves a glowing trail that fades in a second (faster strokes leave longer trails), a click sends out a ring, and typing in a text field raises an energy that makes glitch bands more frequent and taller, then decays. The pure input state (`createAsciiInput`, `pushTrail`, `pushRipple`, `bumpEnergy`, `packMarks`) lives in `ascii.ts`. The canvas paints `--background` itself, and the page surfaces over it go transparent (the home canvas and pages whose root is `main.bg-background`; notes, editors, the graph and plugin panels stay opaque); cards, dialogs, menus, the sidebar and the composer stay opaque. The feed runs at 24 fps, pauses while the document is hidden, shows one static frame with no input response under reduced motion, rebuilds after a lost WebGL context or a change of pixel ratio, and renders nothing without WebGL2. Tune the glyph strength with `GLYPH_STRENGTH` and the input boost with `TOUCH_BOOST` (in `ascii-video.tsx`), and the glyph size, frame rate and input lifetimes in `ascii.ts`.

### Tokens

Each key of `STYLE_TOKEN_KEYS` lands on `<html>` as `--lh-<key>`. Tailwind's utilities read them (the `@theme inline` block in `app/globals.css`), so `rounded-md`, `shadow-lg`, `backdrop-blur-sm`, `border` and `transition` follow the active style. `rounded-full` stays a circle in every style.

| Keys | Utilities | Default |
|---|---|---|
| `radius-xs` … `radius-4xl` | `rounded-xs` … `rounded-4xl`; bare `rounded` = `md` | `0.125rem`, `4px`, `8px`, `12px`, `16px`, `1rem`, `1.5rem`, `2rem` |
| `radius-pill` | the corner of `.lh-pill` | `9999px` |
| `border-width` | bare `border` (`--default-border-width`); `.lh-pill`'s `--bw` | `1px` |
| `shadow-2xs` … `shadow-2xl` | `shadow-2xs` … `shadow-2xl`; bare `shadow` = `sm` | Tailwind v4's shadows |
| `blur-xs` … `blur-3xl` | `blur-*`, `backdrop-blur-*`; bare = `sm` | `4px`, `8px`, `12px`, `16px`, `24px`, `40px`, `64px` |
| `duration` | default transition duration | `150ms` |
| `ease` | default transition timing function | `cubic-bezier(0.4, 0, 0.2, 1)` |

Shadow colour modifiers (`shadow-black/20`, `shadow-primary`, `shadow-[#000]`) are not supported: each `--lh-shadow-*` value carries its own colour, so the modifier is ignored. `lh/surface-roles` reports them.

Derived tokens in `:root` follow the base ones, so a square or instant style reaches literal values too: `--lh-radius-<rung>-in<N>` is N px tighter than the rung, never below 0 (nested corners), and `--lh-duration-<ms>` is named by its Default value (`--lh-duration-75` … `--lh-duration-300`). Use them instead of a literal radius or duration.

### Pipeline

The CSS variables on `<html>` come from four functions:

- `themeVars(colors, mode)` (`src/core/themes.ts`) maps the twelve colors to the shadcn and `--lh-*` color variables. A `border` of `"auto"` paints lines as `AUTO_LINE`, the text color at 12%.
- `styledThemeVars(theme)` (`src/core/theme-styles.ts`) is the whole theme: `themeVars`, then the style's `deriveColors` output, then every `--lh-<key>` token, then `--font-ui`, `--font-prose`, `--font-title` and `--lh-heading-weight` (see [Fonts](#fonts)).
- `appearanceVars(personal, theme)` (`components/settings/appearance.tsx`) is `styledThemeVars(theme)` plus the personal variables: `--lh-prose-size`, `--lh-code-ligatures` and `--lh-transcript-max`.
- `readThemeBoot()` (`src/server/theme-boot.ts`) reads the record and the selected theme file and returns `{ appearance, theme, style, vars }`, with `vars = styledThemeVars(theme)`. `app/layout.tsx` puts them on `<html>` for the first paint.

The first paint and the live `AppearanceProvider` call the same `styledThemeVars`, so they cannot disagree, and the first paint already has the theme's fonts and heading weight. The personal variables arrive when the provider mounts. Both set `data-style="<id>"` on `<html>`.

The vars are inline on `<html>`, and an inline declaration beats every stylesheet rule for the same variable. A token value therefore belongs in the registry: a `:root[data-style=…]` rule that sets `--lh-radius-md` is silently ignored. Stylesheet rules under `data-style` are for what is not a token: selectors, `@supports`, and the surface role variables below. The `:root` values in `app/globals.css` are only fallbacks and must equal the Default style's (`tests/themes.test.ts` pins them).

### Fonts

The theme's `fonts.ui` sets `--font-ui` (the chrome) and `fonts.reading` sets `--font-prose` (lessons, inputs), each with the bundled face as fallback. A `null` theme font falls back to the style's `fonts.ui` / `fonts.prose`, and a `null` there keeps the stylesheet's (JetBrains Mono for UI, Source Sans 3 for prose). `sessionNameSerif: false` sets `--font-title` to the reading font; `true` keeps CMU Serif. `headingWeight` lands as `--lh-heading-weight`. Code stays JetBrains Mono in every style.

### Surface roles

Components name the kind of surface instead of hand-rolling its fill and blur, so a style restyles every surface of one kind at once. The role classes live in `app/globals.css` (`@layer components`):

| Class | Use | Variables | Default look |
| --- | --- | --- | --- |
| `lh-surface-floating` | Chrome over content: toolbars, docks, floating pills and buttons | `--lh-surface-floating-{bg,backdrop,shadow}` | card at 85%, `blur(--lh-blur-sm)`, `--lh-shadow-lg` |
| `lh-surface-raised` | Popovers, menus, dialog and modal shells | `--lh-surface-raised-{bg,backdrop,shadow}` | opaque card, no backdrop, `--lh-shadow-xl` |
| `lh-surface-subtle` | Tinted in-flow cards and rows | `--lh-surface-subtle-bg` | card at 60% |
| `lh-field` | Inset wells and input fields | `--lh-field-bg` | background at 60% |
| `lh-scrim` | Dims the page behind a modal or an overlay pane | `--lh-scrim-{bg,backdrop}` | background at 80%, no backdrop |

A role owns the background, the backdrop filter and, for floating and raised, the elevation. Radius, border width, padding and layout stay utilities on the element, and a utility there (`shadow-xs`, `hover:bg-accent`) wins over the role. The role variables are not set inline, so a style overrides them under `:root[data-style="<id>"]`.

`lh/surface-roles` forbids `backdrop-*` utilities, `[backdrop-filter:…]`, translucent `bg-card/NN`, `bg-popover/NN`, `bg-background/NN` and `bg-black/NN` in class lists, and `backdropFilter` in JSX style objects.

### Glass hooks

Some surfaces are opaque in Default (`bg-card`, `bg-background`), so a surface role class would change their Default look. They carry a neutral `data-glass` attribute instead. It has no styles outside the glass style: `app/glass.css` turns it into translucent glass (blur and refraction chain, specular rim, capsule radius) under `:root[data-style="glass"]`. Other styles ignore it.

| Value | Elements |
| --- | --- |
| `panel` | The composer box (`home.tsx`, `new-session.tsx`, `chat.tsx`) |
| `control` | Study time, chosen document chips, teaching-mode chips and "New style", "Add a provider key", plugin model pills, the Dictate bar. All pills share one material (`--lh-glass-pill-{bg,shadow,hover}`) with the floating role. Selected (`aria-checked` or `aria-expanded`) is one fill step more (`--lh-glass-selected`), no rim and no color |
| `field` | The sidebar search field |
| `segment` | Items of a segmented control (sidebar All/Teaching/Practice, model and thinking pickers): transparent, one fill step more and a small shadow when selected, lighter on hover |
| `sidebar` | The sidebar shell: a rectangular pane against the window's left edge, one fill step lighter than the page (`--lh-glass-side-bg`), no lens. Its right edge is the cut of a glass slab (`--lh-glass-side-edge`): an inset hairline of light, then a soft shade inward. Both are inset because the sidebar column clips anything drawn outside it |
| `primary` | The send and start buttons: an accent-tinted capsule with white icon |
| `dock` | The band under the composer (`new-session.tsx`, `chat.tsx`): keeps the Default page-colored fill, no blur |
| `edge` | The fade above the composer: keeps the Default fade to the page color, no blur |

Use a hook only when a role would change Default. Fills are the `--lh-glass-{panel,pill,side}-bg` variables. The look is Liquid Glass refraction, not frosted blur: on Chromium the fills are thin (pills about 15%, the composer you type in 35%) and the blur is only about 1px, so the backdrop stays sharp in the centre and bends at the edge. No rim is drawn: there is no outline, the lens and the partial specular arc show the edge, and a small neutral shadow plus, in light, a quiet dark hairline (`--lh-glass-edge`, foreground at 7%, light only; in dark there is no hairline and pills are a 6% white step above the page instead) separate the glass from the page. Menus and popovers (`--lh-surface-raised-bg`) keep a medium blur and a fuller fill, since they carry lists of text over other text. Firefox and Safari keep the frosted fallback. The page background is neutral gradients only (`--lh-glass-light` from the top left, `--lh-glass-shade` toward the bottom right), no hue and no texture. Under glass the floating and raised roles keep their own shadow over `shadow-*` utilities on the element, and their flat border is hidden except while a field inside has focus. Color stays out of the chrome: selection is a neutral fill step and focus rings are a neutral line (`--ring` is set on `body`, which wins over the theme's inline value). The accent is left on the send and start buttons only, flat, with a small shadow.

### Adding a style

1. Add the id to `THEME_STYLE_IDS` and an entry to `THEME_STYLES` with `id`, `name`, every token and `fonts`. Settings shows the style picker once a second style exists.
2. Optional: `deriveColors(vars, mode)` returns only the color variables the style changes, computed from the palette's (for example a translucent `--card`). Never hard-code a palette color.
3. Optional: structural rules go in a stylesheet scoped to `:root[data-style="<id>"]`, imported from `app/globals.css`: role variables, a glass backdrop filter with an `@supports` fallback, a brutalist hover invert. Tokens never go there (see [Pipeline](#pipeline)).
4. Pills: a style that squares pills sets `radius-pill`; components do not change. See [pill buttons, In the app](pill-buttons.md#in-the-app).
5. Tests: `tests/themes.test.ts` checks every style defines every token; add a case for its fonts or `deriveColors`. `tests/themes.test.ts` and `tests/themes-api.test.tsx` cover the `style` field of theme files; extend them if the new id needs a case.
6. Check it in the running app (the `run` skill) in a dark and a light palette: settings, chat, a dialog, a popover, the sidebar. Take screenshots.
