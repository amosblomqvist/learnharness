import { abortable } from "./abort.ts";

function unescapeCss(value: string): string {
  return value.replace(/\\([\da-f]{1,6})(?:\r\n|[ \t\n\r\f])?|\\([\s\S])/gi, (_match, hex: string | undefined, character: string | undefined) => {
    if (!hex) return character === "\n" || character === "\r" || character === "\f" ? "" : character!;
    const code = Number.parseInt(hex, 16);
    return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? "\ufffd" : String.fromCodePoint(code);
  });
}
/** CSS family lists may contain quoted commas and escaped quotes/commas. */
export function fontFamilies(value: string): string[] {
  const parts: string[] = []; let start = 0, quote = "";
  for (let index = 0; index < value.length; index++) {
    const character = value[index]!;
    if (character === "\\") { index++; continue; }
    if (quote) { if (character === quote) quote = ""; }
    else if (character === '"' || character === "'") quote = character;
    else if (character === ",") { parts.push(value.slice(start, index)); start = index + 1; }
  }
  parts.push(value.slice(start));
  return parts.map(part => {
    const trimmed = part.trim(), quoted = trimmed.startsWith('"') || trimmed.startsWith("'");
    return unescapeCss(quoted ? trimmed.slice(1, -1) : trimmed.replace(/\s+/g, " ")).toLowerCase();
  }).filter(Boolean);
}
export interface CssUrl { start: number; end: number; url: string }
/** Read URL tokens, not lookalikes inside strings such as local("url(name)"). */
export function cssUrls(value: string): CssUrl[] {
  const urls: CssUrl[] = [];
  const stringEnd = (start: number) => {
    const quote = value[start]!; let index = start + 1;
    while (index < value.length) { if (value[index] === "\\") index += 2; else if (value[index++] === quote) break; }
    return index;
  };
  for (let index = 0; index < value.length;) {
    const character = value[index]!;
    if (character === '"' || character === "'") { index = stringEnd(index); continue; }
    if (value.slice(index, index + 4).toLowerCase() !== "url(" || (index > 0 && /[\w-]/.test(value[index - 1]!))) { index++; continue; }
    const start = index; index += 4;
    while (/\s/.test(value[index] ?? "") && index < value.length) index++;
    let raw: string;
    if (value[index] === '"' || value[index] === "'") {
      const end = stringEnd(index); raw = value.slice(index + 1, end - 1); index = end;
    } else {
      const contentStart = index;
      while (index < value.length && value[index] !== ")") { if (value[index] === "\\") index++; index++; }
      raw = value.slice(contentStart, index).trim();
    }
    while (/\s/.test(value[index] ?? "") && index < value.length) index++;
    if (value[index] !== ")") continue;
    index++; urls.push({ start, end: index, url: unescapeCss(raw) });
  }
  return urls;
}
function readDataUrl(blob: Blob, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const cleanup = () => signal.removeEventListener("abort", abort);
    const abort = () => { reader.abort(); cleanup(); reject(signal.reason); };
    reader.onload = () => { cleanup(); if (typeof reader.result === "string") resolve(reader.result); else reject(new Error("Could not encode a reference font.")); };
    reader.onerror = () => { cleanup(); reject(reader.error ?? new Error("Could not read a reference font.")); };
    signal.addEventListener("abort", abort, { once: true }); reader.readAsDataURL(blob);
  });
}
/** One font file's data URL, shared by every capture in this window. */
interface FontResource { data: Promise<string>; controller: AbortController; waiters: number; settled: boolean }
const resources = new Map<string, FontResource>();
/** Assembled @font-face CSS per selected face list. */
const assembled = new Map<string, string>();
/** Fetch and base64-encode each font file once per window. Captures that
 * overlap share one request; each caller's wait is abortable on its own, and
 * the request is aborted (and dropped) only when its last waiter leaves.
 * Failed or aborted requests are never kept, so the next capture retries. */
async function fontData(url: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  let resource = resources.get(url);
  if (!resource) {
    const controller = new AbortController();
    const created: FontResource = { controller, waiters: 0, settled: false, data: (async () => {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok || response.headers.get("content-type")?.toLowerCase().includes("text/html")) throw new Error(`Could not load a reference font (${response.status}).`);
      const blob = await response.blob();
      if (!blob.size) throw new Error("A reference font was empty.");
      return readDataUrl(blob, controller.signal);
    })() };
    created.data.then(() => { created.settled = true; }, () => { created.settled = true; if (resources.get(url) === created) resources.delete(url); });
    resources.set(url, resource = created);
  }
  const shared = resource;
  shared.waiters++;
  const leave = () => {
    if (--shared.waiters > 0 || shared.settled) return;
    if (resources.get(url) === shared) resources.delete(url);
    shared.controller.abort(signal.reason);
  };
  signal.addEventListener("abort", leave, { once: true });
  try { return await abortable(shared.data, signal); }
  finally { if (!signal.aborted) { signal.removeEventListener("abort", leave); shared.waiters--; } }
}
/** The comma-separated entries of a `src` descriptor. */
export function fontSources(value: string): string[] {
  const sources: string[] = []; let start = 0, depth = 0, quote = "";
  for (let index = 0; index < value.length; index++) {
    const character = value[index]!;
    if (character === "\\") { index++; continue; }
    if (quote) { if (character === quote) quote = ""; }
    else if (character === '"' || character === "'") quote = character;
    else if (character === "(") depth++;
    else if (character === ")") depth = Math.max(0, depth - 1);
    else if (character === "," && !depth) { sources.push(value.slice(start, index).trim()); start = index + 1; }
  }
  sources.push(value.slice(start).trim());
  return sources.filter(Boolean);
}
/** Whether a url() source is one this browser loads: no format hint, or a
 * font format every current engine reads, and no tech() requirement. */
function supportedSource(source: string): boolean {
  const rest = source.slice(source.indexOf(")") + 1);
  if (/tech\(/i.test(rest)) return false;
  const format = /format\(\s*["']?([\w-]+)["']?\s*\)/i.exec(rest)?.[1]?.toLowerCase();
  return !format || ["woff2", "woff", "truetype", "opentype"].includes(format);
}
/** Code point ranges of a `unicode-range` descriptor; undefined when absent (all of Unicode). */
export function unicodeRanges(value: string): [number, number][] | undefined {
  if (!value.trim()) return undefined;
  return value.split(",").flatMap(part => {
    const token = part.trim().replace(/^u\+/i, "");
    if (!token) return [];
    const [low, high] = token.includes("?") ? [token.replace(/\?/g, "0"), token.replace(/\?/g, "F")] : token.split("-");
    const start = Number.parseInt(low!, 16), end = high === undefined ? start : Number.parseInt(high, 16);
    return Number.isNaN(start) || Number.isNaN(end) ? [] : [[start, end] as [number, number]];
  });
}
/** Characters a renderer can add to the text by itself: spaces, ASCII list
 * markers, hyphens, quotes, ellipses, bullets and disclosure triangles. */
const GENERATED = [..."\u2010\u2011\u2018\u2019\u201c\u201d\u2022\u2026\u25aa\u25b8\u25be\u25e6\ufffd"].map(character => character.codePointAt(0)!);
/** Whether a face's subset can draw any of `points`. A browser uses a subset
 * only for the characters in its range, so one that covers none never draws. */
function covers(ranges: [number, number][] | undefined, points: ReadonlySet<number>): boolean {
  if (!ranges) return true;
  for (const [start, end] of ranges) for (const point of points) if (point >= start && point <= end) return true;
  return false;
}
/** Build detached font CSS from browser-parsed, already-loaded stylesheets.
 * `families` (lowercase) skips reading them from the reference again. With
 * `text`, the reference's characters, subsets that cannot draw any of them
 * are left out.
 * Never fetch/parse an imported stylesheet or insert rules into the live page.
 * CSSImportRule.styleSheet has the browser-resolved URL for relative font assets. */
export async function referenceFontCSS(root: HTMLElement, signal: AbortSignal, families?: ReadonlySet<string>, text?: string): Promise<string> {
  signal.throwIfAborted();
  const document = root.ownerDocument, window = document.defaultView!;
  await abortable(document.fonts.ready, signal);
  const used = new Set<string>(families);
  if (!families) for (const element of [root, ...root.querySelectorAll("*")]) {
    for (const family of fontFamilies(window.getComputedStyle(element).fontFamily)) used.add(family);
    for (const pseudo of ["::before", "::after"]) {
      const style = window.getComputedStyle(element, pseudo);
      if (style.content && style.content !== "none" && style.content !== "normal") for (const family of fontFamilies(style.fontFamily)) used.add(family);
    }
  }
  let points: Set<number> | undefined;
  if (text !== undefined) {
    points = new Set(GENERATED);
    for (let point = 0x20; point < 0x7f; point++) points.add(point);
    for (const variant of [text, text.toUpperCase(), text.toLowerCase()]) for (const character of variant) points.add(character.codePointAt(0)!);
  }
  const faces: { css: string; source: string; base: string }[] = [], seen = new Set<CSSStyleSheet>();
  const visitRules = (rules: CSSRuleList, base: string) => {
    for (const rule of rules) {
      if (rule.type === CSSRule.IMPORT_RULE) {
        const imported = (rule as CSSImportRule).styleSheet;
        if (imported) visitSheet(imported);
      } else if (rule.type === CSSRule.FONT_FACE_RULE) {
        const style = (rule as CSSFontFaceRule).style;
        if (fontFamilies(style.fontFamily).some(family => used.has(family)) &&
          (!points || covers(unicodeRanges(style.getPropertyValue("unicode-range")), points))) faces.push({ css: style.cssText, source: style.getPropertyValue("src"), base });
      } else if ("cssRules" in rule) {
        if (rule.type === CSSRule.MEDIA_RULE && !window.matchMedia((rule as CSSMediaRule).conditionText).matches) continue;
        if (rule.type === CSSRule.SUPPORTS_RULE && !window.CSS.supports((rule as CSSSupportsRule).conditionText)) continue;
        visitRules((rule as CSSGroupingRule).cssRules, base);
      }
    }
  };
  const visitSheet = (sheet: CSSStyleSheet) => {
    if (seen.has(sheet) || sheet.disabled || (sheet.media.mediaText && !window.matchMedia(sheet.media.mediaText).matches)) return;
    seen.add(sheet);
    let rules: CSSRuleList;
    try { rules = sheet.cssRules; }
    catch { throw new Error(`Could not inspect the font stylesheet ${sheet.href ?? "(inline)"}.`); }
    visitRules(rules, sheet.href ?? document.baseURI);
  };
  for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) visitSheet(sheet);
  // The same selected faces always produce the same CSS (font data is cached
  // per URL for the window), so skip rebuilding detached rules.
  const key = JSON.stringify(faces.map(face => [face.css, face.source, face.base]));
  const cached = assembled.get(key);
  if (cached !== undefined) { signal.throwIfAborted(); return cached; }
  const result = await Promise.all(faces.map(async face => {
    // A browser uses the first source it supports and can load, so embed only
    // that one (and any local() fonts tried before it), not every format.
    const kept: string[] = [];
    let failure: unknown, embedded = false;
    for (const item of fontSources(face.source)) {
      const token = cssUrls(item)[0];
      if (!token) { kept.push(item); continue; }
      if (!supportedSource(item)) continue;
      try {
        kept.push(token.url.startsWith("data:") ? item : `${item.slice(0, token.start)}url("${await fontData(new URL(token.url, face.base).href, signal)}")${item.slice(token.end)}`);
        embedded = true; break;
      } catch (error) { signal.throwIfAborted(); failure ??= error; }
    }
    if (!embedded && failure) throw failure;
    const source = kept.join(", ");
    const detached = new window.CSSStyleSheet();
    detached.insertRule(`@font-face { ${face.css} }`);
    const rule = detached.cssRules[0] as CSSFontFaceRule;
    rule.style.setProperty("src", source);
    return rule.cssText;
  }));
  signal.throwIfAborted();
  const css = result.join("\n");
  assembled.set(key, css);
  return css;
}
