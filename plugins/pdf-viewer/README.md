# LearnHarness PDF Viewer

Side-by-side PDF viewer plugin for [LearnHarness](https://github.com/amosblomqvist/learnharness) with clickable inline citations, passage highlighting, annotations, search/outline/page navigation, and annotated PDF export.

## Features

- **Resizable split-screen PDF viewer** beside the active teaching or practice session, toggled via the top-bar **PDF** button, `Mod+Shift+P`, clicking an attached `.pdf` chip, or clicking any inline citation pill.
- **Clickable inline citations & hover previews:** Grounded agent messages (including Side Questions) emit clickable `[p. N]` pills (`#pdf-cite?...`) that show a rich hover card (document title, page, highlighted excerpt, and crisp PDF snapshot) and jump directly to the exact page with full-sentence, line-break–aware, de-hyphenated, and fuzzy/IDF passage highlighting.
- **Multi-PDF tab bar & `@pdfname` mentions:** Switch across all PDFs attached or read in the current session, with per-tab close and a persistent **+** (*PDFs in this chat*) switcher. Type `@` in the chat or side-question composer to autocomplete PDFs in the active session as native file chips.
- **Highlights, annotations, native Ask / Add to chat & export:** Select text to highlight in 6 colors, attach auto-saving notes, insert native inline citation chips into the composer (**Add to chat**), open a selection-anchored native Side Question (**Ask**), and export either the original PDF or a copy with embedded PDF `/Highlight` annotations via `pdf-lib`.
- **Lazy collapsible navigation sidebar:** On-demand full-document search with snippet highlighting, cached 1-indexed document outline, and `IntersectionObserver`-lazy supersampled page thumbnails.
- **Theme-aware accents & dark reading mode:** Follows the active LearnHarness theme and **Settings → Appearance → Accent** color automatically via `--lh-accent`, plus a theme-matched inverted PDF dark mode with a **Show original colors** toggle.

## Enabling as a Core Plugin

1. Open **Settings → Core plugins**.
2. Enable **PDF Viewer** (disabled by default).

## Standalone Community Installation

If extracted as a standalone repository:

```bash
npm install
npm run build
```

Copy the generated `dist/` contents into `<LearnHarness data>/plugins/pdf-viewer/dist/`, then click **Refresh** and enable **PDF Viewer** under **Settings → Community plugins**.

## License

AGPL-3.0-only — see `LICENSE` and `THIRD-PARTY.md`.
