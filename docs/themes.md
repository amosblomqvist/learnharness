# Themes

**Settings → Appearance → Theme** sets the app's UI palette.
LearnHarness ships eleven presets: Default (the original dark palette), Catppuccin
Latte, Frappé, Macchiato and Mocha, Rosé Pine and Rosé Pine Dawn, Gruvbox Dark, Ivory, Pastel, and NvChad Onedark.
Each theme declares whether it is dark or light. The native window background
follows the effective background, including your override; native control symbols
choose a contrasting ink. Mermaid diagrams follow the theme's light/dark mode.
Inline widgets take the active theme's colors and fonts as fixed tokens and are
never color-inverted; see [inline widgets](architecture.md#inline-widgets). Demo
cards from older chats keep their previous rendering.
Generated figures keep their own colors and existing inversion controls. Plugins
that use the app's CSS tokens inherit them; plugin-specific palettes and artwork
are not rewritten.

## Overriding single colors

The **Colors** block under the theme grid has one field per theme color. A filled
field wins over the active theme; an empty field uses the theme's value, shown in
its hint. Overrides are kept when you switch themes, so a background you like
survives a change of palette. **Reset all** clears every override.

`background`, `bold` and `italic` keep their pre-theme settings keys
(`appearance.background`, `mdRendering.boldColor`, `mdRendering.italicColor`), so
values set in older versions keep working.

## Theme files

**Export JSON** downloads the active theme with your overrides applied. Importing
that file back reproduces what is on screen. **Import JSON** accepts a file in this
shape:

```json
{
	"name": "My Theme",
	"mode": "dark",
	"colors": {
		"background": "#1e1e2e",
		"surface": "#313244",
		"border": "#45475a",
		"text": "#cdd6f4",
		"textMuted": "#a6adc8",
		"accent": "#cba6f7",
		"bold": "#b4befe",
		"italic": "#f5c2e7",
		"code": "#fab387",
		"error": "#f38ba8",
		"success": "#a6e3a1",
		"warning": "#f9e2af"
	}
}
```

All twelve colors are required, as `#rgb` or `#rrggbb` hex. `mode` is `"dark"` or
`"light"`. A file with a missing or invalid key is refused, and the error names
the key.

| Key | Where it shows |
|---|---|
| `background` | Page background |
| `surface` | Cards, popovers, inputs; hover states derive from it |
| `border` | Borders and input outlines |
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

Imported themes are saved as `<id>.json` in the `themes/` folder of the app data
directory (`data/themes/` in a development checkout, or under Electron `userData`
in the desktop app). The id is a slug of the name; a name that collides with an
existing theme gets a `-2`, `-3`… suffix. Preset ids are reserved.

Removing the active custom theme switches back to Default and keeps your overrides.
If the selected file is removed or becomes invalid outside the app, the UI falls
back to Default; the next appearance save also repairs the saved selection, so
font and other appearance edits remain available.

## Styles

A style sets the shape of the UI: radii, border width, shadows, blur, motion and fonts. A palette (the theme above) sets its colors. The two are independent: the user picks both, a style on the **Style** cards above the theme grid. The choice is saved as `appearance.style` in the settings record, never in theme files; an absent or unknown id resolves to `default`. Styles live in [`src/core/theme-styles.ts`](../src/core/theme-styles.ts) (`THEME_STYLE_IDS`, `THEME_STYLES`). Today only Default exists.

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

`styledThemeVars(theme, appearance)` is the one source of the CSS variables on `<html>`: the palette's colors with overrides, then the style's `deriveColors` output, then every `--lh-<key>` token, then the style fonts. The server's first paint (`readThemeBoot` in `src/server/theme-boot.ts`, used by `app/layout.tsx`) and the live `AppearanceProvider` (`appearanceVars` in `components/settings/appearance.tsx`) both call it, so they cannot disagree. Both also set `data-style="<id>"` on `<html>`.

The vars are inline on `<html>`, and an inline declaration beats every stylesheet rule for the same variable. A token value therefore belongs in the registry: a `:root[data-style=…]` rule that sets `--lh-radius-md` is silently ignored. Stylesheet rules under `data-style` are for what is not a token: selectors, `@supports`, and the surface role variables below. The `:root` values in `app/globals.css` are only fallbacks and must equal the Default style's (`tests/themes.test.ts` pins them).

### Fonts

`fonts.ui` sets `--font-ui` (the chrome); `fonts.prose` sets `--font-prose` (lessons, inputs). `null` keeps the stylesheet's (JetBrains Mono for UI, Source Sans 3 for prose). The user's reading font (`appearance.fontFamily`) wins over `fonts.prose`. Code stays JetBrains Mono in every style.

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

### Adding a style

1. Add the id to `THEME_STYLE_IDS` and an entry to `THEME_STYLES` with `id`, `name`, every token and `fonts`. The Style card appears on its own.
2. Optional: `deriveColors(vars, mode)` returns only the color variables the style changes, computed from the palette's (for example a translucent `--card`). Never hard-code a palette color.
3. Optional: structural rules go in a stylesheet scoped to `:root[data-style="<id>"]`, imported from `app/globals.css`: role variables, a glass backdrop filter with an `@supports` fallback, a brutalist hover invert. Tokens never go there (see [Pipeline](#pipeline)).
4. Pills: a style that squares pills sets `radius-pill`; components do not change. See [pill buttons, In the app](pill-buttons.md#in-the-app).
5. Tests: `tests/themes.test.ts` checks every style defines every token; add a case for its fonts or `deriveColors`. `tests/settings-store.test.ts`, `tests/settings.test.ts` and `tests/settings-style-cards.test.tsx` cover the setting and the cards; extend them if the new id needs a case.
6. Check it in the running app (the `run` skill) in a dark and a light palette: settings, chat, a dialog, a popover, the sidebar. Take screenshots.
