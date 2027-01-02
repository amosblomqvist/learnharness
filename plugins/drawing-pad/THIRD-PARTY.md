# Attribution and licenses

## Handwriting contribution (adapted mechanics)

Pressure-sensitive strokes, whole-stroke segment-distance erasing, undo history,
mouse/stylus pointer handling, and frozen background composition are adapted from:

- Repository: https://github.com/hrdkj/learnharness
- Branch: `codex/handwriting-contribution`
- Reviewed commit: `48dd022`
- Files: `src/core/question-writing.ts`, `components/question-writing.tsx`,
  `components/question-writing-capture.ts`
- License: AGPL-3.0-only, the same license as LearnHarness and this plugin.

This is plugin-owned code using public host capabilities, not a copy of the
contribution's private native UI integration. The plugin adds per-session lifetime,
settings, submission interception, and practice-specific acceptance/reset behavior.

## html-to-image 1.11.13

https://github.com/bubkoo/html-to-image

MIT licensed. Bundled solely to capture plugin-owned rendered reference DOM; the
package license is copied to `dist/licenses/html-to-image-LICENSE` during build.

## Lucide icons (lucide-react 1.33.0)

https://lucide.dev — `pencil-line`, `minus`, `plus`

ISC License

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

## qrcode-generator 2.0.4

https://github.com/kazuhikoarase/qrcode-generator

MIT licensed, Copyright (c) 2009 Kazuhiko Arase. Bundled to draw the tablet pairing QR code. The package
has no license file, so its notice is kept in `licenses/` and copied to `dist/licenses/` during build.
