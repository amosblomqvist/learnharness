/** The computed properties html-to-image copies onto its clone, in copy order.
 * It writes them into one inline declaration block, and in Chromium a
 * `vertical-align` that follows `baseline-source` resets it to `auto`. The
 * host's inline formulas are inline-block scrollers that sit on the text
 * baseline only through `baseline-source: first`; reset, each one drops to
 * its bottom edge and floats above the text. Copy `baseline-source` last. */
export function cloneStyleProperties(names: ArrayLike<string>): string[] {
  const all = Array.from(names);
  return all.includes("baseline-source") ? [...all.filter(name => name !== "baseline-source"), "baseline-source"] : all;
}
