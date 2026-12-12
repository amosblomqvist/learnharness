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

## Surface roles

A theme style (`src/core/theme-styles.ts`) restyles surfaces by role, so components name the kind of surface instead of hand-rolling its fill and blur. The role classes live in `app/globals.css` (`@layer components`):

| Class | Use | Default look |
| --- | --- | --- |
| `lh-surface-floating` | Chrome over content: toolbars, docks, floating pills and buttons | card at 85%, `blur(--lh-blur-sm)`, `--lh-shadow-lg` |
| `lh-surface-raised` | Popovers, menus, dialog and modal shells | opaque card, no backdrop, `--lh-shadow-xl` |
| `lh-surface-subtle` | Tinted in-flow cards and rows | card at 60% |
| `lh-field` | Inset wells and input fields | background at 60% |
| `lh-scrim` | Dims the page behind a modal or an overlay pane | background at 80%, no backdrop |

A role owns the background, the backdrop filter and, for floating and raised, the elevation. Radius, border width, padding and layout stay utilities on the element, and a utility there (`shadow-xs`, `hover:bg-accent`) wins over the role. A style changes a role by setting its variables, for example under `:root[data-style="…"]`: `--lh-surface-floating-{bg,backdrop,shadow}`, `--lh-surface-raised-{bg,backdrop,shadow}`, `--lh-surface-subtle-bg`, `--lh-field-bg`, `--lh-scrim-{bg,backdrop}`.

`lh/surface-roles` forbids `backdrop-*` utilities, `[backdrop-filter:…]`, translucent `bg-card/NN`, `bg-popover/NN`, `bg-background/NN` and `bg-black/NN` in class lists, and `backdropFilter` in JSX style objects.
