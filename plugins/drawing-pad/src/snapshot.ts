import { abortable } from "./abort.ts";
import { cloneStyleProperties } from "./clone-styles.ts";
import { cssUrls, fontFamilies } from "./fonts.ts";

const XHTML = "http://www.w3.org/1999/xhtml", SVG = "http://www.w3.org/2000/svg";
/** Attributes that never affect the picture: the clone's look comes only from
 * its inline styles, so data, ARIA, links and event handlers are dead weight. */
const DROPPED_ATTRIBUTE = /^(style|on.*|data-.*|aria-.*|role|tabindex|title|href|srcset|sizes|loading|decoding|fetchpriority|draggable|contenteditable|spellcheck|autocomplete)$/i;
const XML_NAME = /^[A-Za-z_][\w.-]*$/;

/** Logical properties: each is another name for a physical one in the
 * element's writing mode, which the clone copies instead. */
const LOGICAL = /^((min-|max-)?(block|inline)-size|(border|margin|padding|inset)-(block|inline)-.*|border-(start|end)-(start|end)-radius|corner-(start|end)-(start|end)-shape|contain-intrinsic-(block|inline)-size|overflow-(block|inline))$/;
/** Properties only SVG content reads. Inline SVG is copied whole, so only its
 * outer element needs them. */
const SVG_ONLY = /^(buffered-rendering|clip-rule|color-interpolation|color-rendering|cx|cy|d|fill|fill-opacity|fill-rule|flood-color|flood-opacity|lighting-color|marker-(start|mid|end)|mask-type|r|rx|ry|shape-rendering|stop-color|stop-opacity|stroke|stroke-.*|text-anchor|vector-effect|x|y)$/;
/** Properties that cannot affect an element while another of its properties
 * (or its parent's display) has a given value, such as outline colors without
 * an outline. Reading them is most of a capture's cost, so they are skipped;
 * the clone then keeps the parent's value, which cannot show either. */
type Read = (name: string) => string;
const GATES: { when(read: Read, parentDisplay: string, element: Element): boolean; members: RegExp }[] = [
  { when: read => read("background-image") === "none", members: /^background-(attachment|blend-mode|origin|position|repeat|size)$/ },
  { when: read => read("mask-image") === "none", members: /^(mask-(clip|composite|mode|origin|position|repeat|size)|-webkit-mask-position-[xy])$/ },
  { when: read => read("-webkit-mask-box-image-source") === "none", members: /^-webkit-mask-box-image-(outset|repeat|slice|width)$/ },
  { when: read => read("border-image-source") === "none", members: /^border-image-(outset|repeat|slice|width)$/ },
  { when: read => read("outline-style") === "none", members: /^outline-(color|offset|width)$/ },
  ...["top", "right", "bottom", "left"].map(side => ({ when: (read: Read) => /^(none|hidden)$/.test(read(`border-${side}-style`)),
    members: new RegExp(`^border-${side}-(color|width)$`) })),
  { when: read => read("text-emphasis-style") === "none", members: /^text-emphasis-(color|position)$/ },
  { when: read => read("offset-path") === "none", members: /^offset-(anchor|distance|position|rotate)$/ },
  { when: read => read("shape-outside") === "none", members: /^shape-(margin|image-threshold)$/ },
  { when: read => /^(none|hidden)$/.test(read("column-rule-style")), members: /^column-rule-(break|color|inset-.*|visibility-items|width)$/ },
  { when: read => /^(none|hidden)$/.test(read("row-rule-style")), members: /^row-rule-(break|color|inset-.*|visibility-items|width)$/ },
  { when: read => /^(none|hidden)$/.test(read("column-rule-style")) && /^(none|hidden)$/.test(read("row-rule-style")), members: /^rule-overlap$/ },
  { when: read => ["top-left", "top-right", "bottom-left", "bottom-right"].every(corner => read(`border-${corner}-radius`) === "0px"),
    members: /^corner-(top|bottom)-(left|right)-shape$/ },
  { when: read => !read("display").includes("grid"), members: /^grid-(auto-(columns|flow|rows)|template-(areas|columns|rows))$/ },
  { when: read => !read("display").includes("flex"), members: /^flex-(direction|wrap|line-count)$/ },
  { when: read => !read("display").includes("-webkit-box"), members: /^-webkit-box-(align|direction|orient|pack)$/ },
  { when: (_read, parentDisplay) => !/flex|grid|-webkit-box|contents/.test(parentDisplay), members: /^(order|flex-(basis|grow|shrink)|grid-(row|column)-(start|end)|-webkit-box-(flex|ordinal-group))$/ },
  { when: (_read, _parentDisplay, element) => !/^(img|video|canvas|iframe|embed|object|input)$/.test(element.localName), members: /^object-(fit|position|view-box)$/ },
  { when: read => !read("display").includes("table"), members: /^(table-layout|border-collapse|empty-cells|caption-side|-webkit-border-(horizontal|vertical)-spacing)$/ },
  { when: read => !read("display").includes("list-item"), members: /^list-style-(image|position|type)$/ },
  { when: read => read("column-count") === "auto" && read("column-width") === "auto", members: /^column-(fill|height|wrap)$/ },
  { when: read => read("contain") === "none" && read("content-visibility") === "visible", members: /^contain-intrinsic-(width|height|size)$/ },
  { when: read => /^(visible|clip)$/.test(read("overflow-x")) && /^(visible|clip)$/.test(read("overflow-y")), members: /^(scrollbar-(color|gutter|width)|text-overflow)$/ },
  { when: read => ["transform", "rotate", "scale", "translate", "offset-path"].every(name => read(name) === "none"), members: /^transform-(origin|box)$/ },
  { when: read => read("perspective") === "none", members: /^perspective-origin$/ },
];
interface Properties {
  names: string[]; fontSize: number; fontFamily: number; direction: number; unicodeBidi: number; baselineSource: number; display: number;
  /** Indices never read below the clone root, and read only for SVG elements. */
  logical: number[]; svgOnly: number[];
  gates: { when: (typeof GATES)[number]["when"]; members: number[] }[];
  /** Listed properties that are shorthands here (such as `vertical-align`,
   * which sets `baseline-source`), with the listed longhands they reset. */
  longhands: Map<number, number[]>;
}
let properties: Properties | undefined;
function styleProperties(): Properties {
  if (!properties) {
    const names = cloneStyleProperties(getComputedStyle(document.documentElement));
    const matching = (pattern: RegExp) => names.flatMap((name, index) => pattern.test(name) ? [index] : []);
    const longhands = new Map<number, number[]>(), probe = document.createElement("div").style;
    names.forEach((name, position) => {
      probe.cssText = ""; probe.setProperty(name, "initial");
      const parts = Array.from({ length: probe.length }, (_, part) => names.indexOf(probe.item(part))).filter(part => part >= 0 && part !== position);
      if (parts.length) longhands.set(position, parts);
    });
    properties = { names, fontSize: names.indexOf("font-size"), fontFamily: names.indexOf("font-family"),
      direction: names.indexOf("direction"), unicodeBidi: names.indexOf("unicode-bidi"), baselineSource: names.indexOf("baseline-source"),
      display: names.indexOf("display"),
      logical: matching(LOGICAL), svgOnly: matching(SVG_ONLY), gates: GATES.map(gate => ({ when: gate.when, members: matching(gate.members) })), longhands };
  }
  return properties;
}
/** The snapshot renders every font a little smaller than the page: it has
 * always drawn text at floor(size) - 0.1 px. Keep that, so pictures look the
 * same as before; their frozen boxes were measured at the page's sizes. */
function snapshotFontSize(value: string): string {
  return value.endsWith("px") ? `${Math.floor(Number.parseFloat(value)) - 0.1}px` : value;
}

interface Pending { images: { element: Element; url: string; attribute: "src" | "href" }[]; backgrounds: { element: Element; declaration: string; value: string }[] }
/** A laid-out subtree copied into a detached clone. Every element carries only
 * the computed values that differ from its parent's, after `all: inherit`, so
 * every other property takes the parent's (already resolved) value. The clone
 * then computes the same values as a copy of the full computed style, at a
 * small fraction of the size. `text` holds every character the clone draws,
 * or is undefined when it can draw characters that are not in its text (such
 * as counters in another script). */
export interface Clone { root: HTMLElement; width: number; height: number; families: Set<string>; text?: string; pending: Pending }
/** List markers and text transforms that draw only ASCII or the text's own characters. */
const PLAIN_MARKER = /^(none|disc|circle|square|decimal|decimal-leading-zero|(lower|upper)-(alpha|latin|roman))$/;
const PLAIN_TRANSFORM = /^(none|uppercase|lowercase|capitalize)$/;

export function cloneReference(source: HTMLElement, size: { width: number; height: number }): Clone {
  const { names, fontSize, fontFamily, direction, unicodeBidi, baselineSource, display, logical, svgOnly, gates, longhands } = styleProperties();
  const view = source.ownerDocument.defaultView!;
  // Clones live in an inert document, so their images and media never load.
  const inert = document.implementation.createHTMLDocument("");
  const families = new Set<string>();
  const pending: Pending = { images: [], backgrounds: [] };
  let pseudoCount = 0, text = "", plain = true;
  const listStyle = names.indexOf("list-style-type"), transform = names.indexOf("text-transform");
  const index = new Map(names.map((name, position) => [name, position]));
  const addFamilies = (value: string) => { for (const family of fontFamilies(value)) families.add(family); };
  /** Every computed value, for the clone root and pseudo-elements. */
  const readAll = (style: CSSStyleDeclaration, own: boolean) => {
    const values = new Array<string>(names.length);
    for (let position = 0; position < names.length; position++) values[position] = style.getPropertyValue(names[position]!);
    if (own && fontSize >= 0) values[fontSize] = snapshotFontSize(values[fontSize]!);
    return values;
  };
  /** The values the clone of an element computes: its own where they can
   * show, and its parent's (`skipped`) where they cannot. */
  const readElement = (style: CSSStyleDeclaration, element: Element, parent: string[], skipped: Uint8Array) => {
    const values = new Array<string>(names.length);
    const read: Read = name => {
      const position = index.get(name);
      if (position === undefined) return style.getPropertyValue(name);
      return values[position] ??= style.getPropertyValue(name);
    };
    for (const position of logical) skipped[position] = 1;
    if (element.namespaceURI !== SVG) for (const position of svgOnly) skipped[position] = 1;
    const parentDisplay = parent[display] ?? "";
    for (const gate of gates) if (gate.when(read, parentDisplay, element)) for (const position of gate.members) skipped[position] = 1;
    for (let position = 0; position < names.length; position++) {
      if (skipped[position]) values[position] = parent[position]!;
      else values[position] ??= style.getPropertyValue(names[position]!);
    }
    if (fontSize >= 0) values[fontSize] = snapshotFontSize(values[fontSize]!);
    return values;
  };
  /** Declarations for `values` under a parent with `parent` values (none for the root). */
  const declarations = (values: string[], parent: string[] | undefined, element: Element | undefined, skipped?: Uint8Array) => {
    let text = parent ? "all:inherit;" : "", reset: number[] | undefined;
    for (let position = 0; position < names.length; position++) {
      const value = values[position]!;
      if (parent) {
        if (skipped?.[position]) continue;
        // `all` leaves direction and unicode-bidi alone: the first inherits
        // as usual, the second falls back to its initial or user-agent value.
        if (position === direction) { if (value === parent[position] && !element?.hasAttribute("dir")) continue; }
        else if (position === unicodeBidi) { if (value === "normal" && !element?.hasAttribute("dir") && !/^(bdi|bdo|output)$/.test(element?.localName ?? "")) continue; }
        // Under `all: inherit` Chromium computes baseline-source as `auto`,
        // not the parent's value, so any other value is written. Inline math
        // glued to its punctuation is a first-baseline box inside another.
        else if (position === baselineSource) { if (value === "auto" && value === parent[position]) continue; }
        else if (value === parent[position]) continue;
      }
      // A property without a value falls back to its user-agent value, as an
      // absent declaration would.
      text += value ? `${names[position]}:${value};` : parent ? `${names[position]}:revert;` : "";
      const parts = parent && longhands.get(position);
      if (parts) (reset ??= []).push(...parts);
    }
    // A shorthand resets its longhands, so write them again after it.
    for (const position of reset ?? []) if (values[position]) text += `${names[position]}:${values[position]};`;
    return text;
  };
  const embed = (element: Element, values: string[]) => {
    for (const name of ["background-image", "mask-image"]) {
      const position = index.get(name), value = position === undefined ? "" : values[position]!;
      if (value.includes("url(") && cssUrls(value).some(token => !token.url.startsWith("data:")))
        pending.backgrounds.push({ element, declaration: name, value });
    }
  };
  const pseudos = (element: Element, clone: Element, values: string[]) => {
    let rules = "";
    for (const pseudo of ["::before", "::after"]) {
      const style = view.getComputedStyle(element, pseudo);
      const content = style.getPropertyValue("content");
      if (!content || content === "none" || content === "normal") continue;
      addFamilies(style.getPropertyValue("font-family")); text += content;
      if (/counter|attr\(|quote/.test(content)) plain = false;
      const pseudoValues = readAll(style, false);
      const name = `drawing-pad-pseudo-${++pseudoCount}`;
      clone.setAttribute("class", `${clone.getAttribute("class") ?? ""} ${name}`.trim());
      rules += `.${name}${pseudo}{${declarations(pseudoValues, values, undefined)}content:${content};}`;
    }
    if (rules) {
      const style = inert.createElementNS(XHTML, "style"); style.textContent = rules; clone.append(style);
    }
  };
  const copyAttributes = (element: Element, clone: Element) => {
    for (const attribute of element.attributes) {
      if (attribute.namespaceURI || DROPPED_ATTRIBUTE.test(attribute.name) || !XML_NAME.test(attribute.name)) continue;
      clone.setAttribute(attribute.name, attribute.value);
    }
  };
  const visit = (element: Element, parent: string[] | undefined): Node | undefined => {
    const style = view.getComputedStyle(element);
    const skipped = new Uint8Array(names.length);
    const values = parent ? readElement(style, element, parent, skipped) : readAll(style, true);
    if (!parent) {
      // The root is placed at the image origin at exactly the image size; its
      // children inherit these values, not the ones it has in the page.
      const place: Record<string, string> = { width: `${size.width}px`, height: `${size.height}px`, "inline-size": `${size.width}px`,
        "block-size": `${size.height}px`, position: "static", left: "0px", top: "0px", "inset-inline-start": "0px", "inset-block-start": "0px",
        "max-height": "none", "max-block-size": "none", "overflow-x": "visible", "overflow-y": "visible", "overflow-inline": "visible", "overflow-block": "visible" };
      for (const [name, value] of Object.entries(place)) { const position = index.get(name); if (position !== undefined) values[position] = value; }
    }
    addFamilies(values[fontFamily]!);
    if ((listStyle >= 0 && !PLAIN_MARKER.test(values[listStyle]!)) || (transform >= 0 && !PLAIN_TRANSFORM.test(values[transform]!))) plain = false;
    if (element.namespaceURI === SVG && element.localName === "svg") {
      // An inline SVG is copied whole: its parts keep their own attributes and
      // styles, and only the outer element takes the page's computed style.
      const clone = inert.importNode(element, true);
      text += element.textContent ?? "";
      for (const part of element.querySelectorAll("*")) addFamilies(view.getComputedStyle(part).fontFamily);
      for (const image of clone.querySelectorAll("image")) {
        const url = image.getAttribute("href") ?? image.getAttributeNS("http://www.w3.org/1999/xlink", "href");
        if (url && !url.startsWith("data:")) pending.images.push({ element: image, url: new URL(url, document.baseURI).href, attribute: "href" });
      }
      // Its parts may read custom properties (Pele diagrams keep their colors
      // in them, set in the outer element's own style), which the clone's
      // style does not carry: write the ones read, resolved, for them to inherit.
      let custom = "";
      for (const name of new Set(element.outerHTML.match(/var\(\s*--[\w-]+/g)?.map(match => match.slice(4).trim()))) {
        const value = style.getPropertyValue(name);
        if (value) custom += `${name}:${value};`;
      }
      clone.setAttribute("style", declarations(values, parent, element, skipped) + custom);
      embed(clone, values);
      return clone;
    }
    let clone: Element;
    if (element instanceof HTMLCanvasElement) {
      let data = "data:,";
      try { data = element.toDataURL(); } catch { /* A tainted canvas is left blank. */ }
      clone = inert.createElementNS(XHTML, data === "data:," ? "canvas" : "img");
      if (data !== "data:,") clone.setAttribute("src", data);
    } else {
      clone = inert.createElementNS(element.namespaceURI ?? XHTML, element.localName);
      copyAttributes(element, clone);
    }
    clone.setAttribute("style", declarations(values, parent, element, skipped));
    embed(clone, values);
    if (element instanceof HTMLImageElement) {
      const url = element.currentSrc || element.src;
      if (url && !url.startsWith("data:")) pending.images.push({ element: clone, url, attribute: "src" });
      else if (url) clone.setAttribute("src", url);
    }
    const children = element instanceof HTMLSlotElement ? element.assignedNodes() : (element.shadowRoot ?? element).childNodes;
    if (!(element instanceof HTMLCanvasElement) && !(element instanceof HTMLVideoElement)) for (const child of children) {
      if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE) {
        const value = child.nodeValue ?? ""; text += value; clone.append(inert.createTextNode(value));
      }
      else if (child.nodeType === Node.ELEMENT_NODE) { const copy = visit(child as Element, values); if (copy) clone.append(copy); }
      // A comment splits the text around it into runs that are shaped apart,
      // without kerning across it, so keep where it was.
      else if (child.nodeType === Node.COMMENT_NODE) clone.append(inert.createComment(""));
    }
    if (element instanceof HTMLTextAreaElement) { clone.textContent = element.value; text += element.value; }
    if (element instanceof HTMLInputElement) { clone.setAttribute("value", element.value); text += element.value; }
    if (element instanceof HTMLImageElement) text += element.alt;
    if (element instanceof HTMLSelectElement) for (const option of clone.children)
      if (option.getAttribute("value") === element.value) option.setAttribute("selected", "");
    pseudos(element, clone, values);
    return clone;
  };
  const root = visit(source, undefined) as HTMLElement;
  return { root, width: size.width, height: size.height, families, ...(plain ? { text } : {}), pending };
}

function readDataUrl(blob: Blob, signal: AbortSignal): Promise<string> {
  return abortable(new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Could not encode a reference image."));
    reader.onerror = () => reject(reader.error ?? new Error("Could not read a reference image."));
    reader.readAsDataURL(blob);
  }), signal);
}
/** Image data URLs, shared by every capture in this window. A failed image is
 * left out of the picture, as a broken image would be, and retried next time. */
const images = new Map<string, Promise<string>>();
function imageData(url: string, signal: AbortSignal): Promise<string> {
  let data = images.get(url);
  if (!data) {
    data = (async () => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Could not load a reference image (${response.status}).`);
      return readDataUrl(await response.blob(), new AbortController().signal);
    })();
    images.set(url, data);
    data.catch(() => { if (images.get(url) === data) images.delete(url); });
  }
  return abortable(data, signal);
}
async function embedResources(pending: Pending, signal: AbortSignal): Promise<void> {
  const quiet = (url: string) => imageData(url, signal).catch(error => { signal.throwIfAborted(); console.warn(error); return ""; });
  await Promise.all([
    ...pending.images.map(async ({ element, url, attribute }) => { element.setAttribute(attribute, await quiet(url)); }),
    ...pending.backgrounds.map(async ({ element, declaration, value }) => {
      let embedded = "", offset = 0;
      for (const token of cssUrls(value)) {
        embedded += value.slice(offset, token.start);
        embedded += token.url.startsWith("data:") ? value.slice(token.start, token.end) : `url("${await quiet(new URL(token.url, document.baseURI).href)}")`;
        offset = token.end;
      }
      embedded += value.slice(offset);
      element.setAttribute("style", `${element.getAttribute("style") ?? ""}${declaration}:${embedded};`);
    }),
  ]);
}

/** Serialize a clone as an SVG image of its CSS-pixel size. */
export async function cloneToSvg(clone: Clone, fontCSS: string, signal: AbortSignal): Promise<string> {
  await embedResources(clone.pending, signal);
  const { root, width, height } = clone;
  if (fontCSS) { const style = root.ownerDocument.createElementNS(XHTML, "style"); style.textContent = fontCSS; root.prepend(style); }
  const markup = new XMLSerializer().serializeToString(root);
  const svg = `<svg xmlns="${SVG}" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<foreignObject width="100%" height="100%" x="0" y="0" externalResourcesRequired="true">${markup}</foreignObject></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
