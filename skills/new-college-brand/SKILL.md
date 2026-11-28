---
name: new-college-brand
description: Create, change, validate and build a college brand pack for Study (brands/<id>/ — colors light+dark, fonts, radius, logo, favicon, desktop icon, home welcome). Use when onboarding a new college client, restyling an existing college, or building a college's web/desktop app.
---

# New college brand pack

A brand pack is one folder, `brands/<id>/`, that controls the whole look of a
Study build for one college. The schema, build commands and rules are in
[docs/brands.md](../../docs/brands.md); read it first.

## 1. Gather from the user (ask, never guess)

- Pack id: short lowercase slug, for example `northfield`.
- The college's full name and the domain the build will be served from
  (`study.<college>.ac.in`).
- Brand colors. Ask for official hex values. If they only give one or two,
  propose full light and dark palettes and get approval.
- Fonts for headings, body and code. Any Google Fonts family works.
- The logo as an SVG file the college supplied. Never recreate or trace a real
  college's crest; use only files the college provides.
- Optional welcome-banner image (`hero.webp`, `hero.jpg` or `hero.png`, at most 1 MB).
- Greeting and tagline wording.

## 2. Create and fill the pack

```sh
npm run brand:new -- <id> "<College full name>"
```

This copies the base `study` pack. Then edit `brands/<id>/brand.json` (domain,
greeting, tagline, fonts, radius, both palettes), replace `brands/<id>/logo.svg`,
and optionally add the hero image.

Palette rules: all 12 keys in both `light` and `dark`, as `#rgb` or `#rrggbb`.
`text` and `textMuted` must read clearly on `background` and `surface`. `accent`
is used for focus rings, toggles and the main button.

## 3. Check it

```sh
npm run brand:validate -- <id>
npm run dev            # then open http://localhost:3000/dev/brands
```

The gallery shows every pack in light and dark. Fix any `FAIL` line the
validator prints; it names the exact field.

## 4. Build for the college

```sh
STUDY_BRAND=<id> npm run dev          # try it as the full app
STUDY_BRAND=<id> npm run build        # web build
STUDY_BRAND=<id> npm run desktop:dist # desktop app (icons from logo.svg)
```

On Windows PowerShell, set the variable first: `$env:STUDY_BRAND = "<id>"`.

## Rules

- The product is always called "Study". Only the domain, logo, colors, fonts and
  welcome text change per college.
- Students cannot change the look. Only the reading font size stays adjustable.
- `STUDY_BRAND=none` is for development only (the old theme picker).
