/** Properties that cannot change how a frozen picture looks: motion, input,
 * scrolling and anchoring (positions are copied resolved). Not color-scheme or
 * accent-color, which draw form controls and scrollbars, nor fragmentation,
 * ruby, MathML, hyphenation or locale properties, which change layout. */
const NON_VISUAL = /^(animation.*|transition.*|cursor|pointer-events|user-select|-webkit-user-(select|drag|modify)|touch-action|caret-.*|scroll-(?!bar).*|overscroll-.*|view-transition-.*|anchor-.*|position-anchor|position-try.*|interactivity|field-sizing|speak.*|page|app-region|interpolate-size|timeline-.*|scroll-timeline.*|view-timeline.*|animation-timeline|animation-range.*|transition-behavior|-webkit-tap-highlight-color|-webkit-highlight|reading-.*|forced-color-adjust|print-color-adjust|-webkit-print-color-adjust|navigation)$/;
/** The computed properties copied onto the snapshot clone, in copy order.
 * Custom properties are skipped: the clone carries resolved values, so nothing
 * in it reads a var(). The clone writes them into one inline declaration
 * block, and in Chromium a `vertical-align` that follows `baseline-source`
 * resets it to `auto`. The host's inline formulas are inline-block scrollers
 * that sit on the text baseline only through `baseline-source: first`; reset,
 * each one drops to its bottom edge and floats above the text. Copy
 * `baseline-source` last. */
export function cloneStyleProperties(names: ArrayLike<string>): string[] {
  const all = Array.from(names).filter(name => !name.startsWith("--") && !NON_VISUAL.test(name));
  return all.includes("baseline-source") ? [...all.filter(name => name !== "baseline-source"), "baseline-source"] : all;
}
