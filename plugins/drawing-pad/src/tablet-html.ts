import { DEFAULT_TABLET_THEME as DARK } from "./tablet-protocol.ts";

/** The tablet page shell and manifest. Every URL is relative: the page lives at
 * /t/<device token>/ so the home-screen bookmark carries its own credential
 * (iOS keeps Safari and home-screen storage apart, so cookies would not survive). */
export const TABLET_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="Drawing Pad">
<link rel="manifest" href="manifest.webmanifest">
<link rel="icon" href="data:,">
<title>Drawing Pad</title>
<style>
:root { --bg: ${DARK.background}; --fg: ${DARK.foreground}; --muted: ${DARK.muted}; --border: ${DARK.border}; }
* { box-sizing: border-box; -webkit-tap-highlight-color: transparent; touch-action: manipulation; }
html, body { margin: 0; height: 100%; overflow: hidden; overscroll-behavior: none; background: var(--bg); color: var(--fg);
  font: 14px/1.5 ui-monospace, SFMono-Regular, "Roboto Mono", monospace; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
#viewport { position: fixed; inset: 0; overflow: hidden; }
#paper { position: absolute; inset: 0; overflow: hidden; }
#bg { position: absolute; max-width: none; max-height: none; pointer-events: none; }
#bg[hidden], #paper[hidden], #status[hidden] { display: none; }
#ink { position: absolute; inset: 0; width: 100%; height: 100%; touch-action: none; }
#tools { position: fixed; top: max(8px, env(safe-area-inset-top)); left: max(12px, env(safe-area-inset-left)); z-index: 2; display: flex; gap: 6px; align-items: center; }
#tools button { height: 40px; min-width: 40px; padding: 0 12px; border-radius: 8px; border: 1px solid var(--border); background: var(--bg); color: var(--fg);
  font: inherit; display: inline-flex; align-items: center; justify-content: center; }
#tools button:has(svg) { width: 40px; padding: 0; }
#tools button svg { width: 18px; height: 18px; }
#tools button[aria-pressed="true"] { background: var(--fg); border-color: var(--fg); color: var(--bg); }
#tools button:disabled { color: var(--muted); border-color: color-mix(in srgb, var(--border) 50%, transparent); }
#dot { width: 8px; height: 8px; margin-right: 6px; border-radius: 50%; background: var(--muted); }
#dot[data-on="true"] { background: #22c55e; }
#status { position: fixed; inset: 0; z-index: 1; display: flex; align-items: center; justify-content: center; padding: 32px; text-align: center; color: var(--muted); }
</style>
</head>
<body>
<div id="viewport"><div id="paper" hidden><img id="bg" alt="" hidden><canvas id="ink"></canvas></div></div>
<div id="tools" role="toolbar" aria-label="Drawing tools">
<span id="dot" title="Connection"></span>
<button id="pen" aria-label="Pen" aria-pressed="true" disabled></button>
<button id="eraser" aria-label="Eraser" aria-pressed="false" disabled></button>
<button id="undo" aria-label="Undo" disabled></button>
<button id="clear" disabled>Clear</button>
</div>
<div id="status" role="status">Connecting…</div>
<script src="app.js"></script>
</body>
</html>
`;
export const TABLET_MANIFEST = JSON.stringify({ name: "LearnHarness Drawing Pad", short_name: "Drawing Pad", start_url: "./", scope: "./", display: "standalone",
  orientation: "any", background_color: DARK.background, theme_color: DARK.background });
