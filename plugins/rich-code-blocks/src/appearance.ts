import type { Language } from "./contract.ts";

// Distinct variables retain the original paint when a definition is used by a
// mask, while ordinary visible ink inherits the host's theme Text color.
const NEUTRALS = [
  { color: "rgb(0, 0, 0)", original: "#000000", variable: "--rich-code-blocks-black" },
  { color: "rgb(34, 34, 34)", original: "#222222", variable: "--rich-code-blocks-carbon" },
  { color: "rgb(102, 102, 102)", original: "#666666", variable: "--rich-code-blocks-hydrogen" },
] as const;

// One dark-mode contrast correction for TikZ's blue!70!black highlights.
const TIKZ_BLUE = { original: "#0000b3", variable: "--rich-code-blocks-tikz-blue" } as const;
// Neutral black TikZ ink over opaque light fills stays dark in dark mode and
// follows ordinary theme Text in light mode.
const INK_ON_LIGHT = { original: "#000000", variable: "--rich-code-blocks-ink-on-light" } as const;
const MIN_BLACK_CONTRAST = 4.5;
const SHAPE_TAGS = new Set(["path", "rect", "circle", "ellipse", "polygon", "polyline"]);
const NON_RENDERED_ANCESTORS = "defs,clipPath,mask,pattern,linearGradient,radialGradient,marker";

interface Rgba { r: number; g: number; b: number; a: number; }
type PaintLayer =
  | { kind: "shape"; shape: SVGGeometryElement; light: boolean; minX: number; minY: number; maxX: number; maxY: number; ctm: DOMMatrix; inv?: DOMMatrix | null }
  | { kind: "use"; light: false; minX: number; minY: number; maxX: number; maxY: number };

function parseOpacity(raw: string): number | null {
  const value = raw.trim();
  if (/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(value)) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(0, Math.min(1, number)) : null;
  }
  if (/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?%$/.test(value)) {
    const number = Number(value.slice(0, -1)) / 100;
    return Number.isFinite(number) ? Math.max(0, Math.min(1, number)) : null;
  }
  return null;
}

function contrastWithBlack(r: number, g: number, b: number): number {
  const linear = (channel: number) => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const luminance = 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  return (luminance + 0.05) / 0.05;
}

function hasAncestorAttribute(element: Element, stop: Element, names: readonly string[]): boolean {
  for (let node: Element | null = element; node; node = node.parentElement) {
    for (const name of names) {
      const value = node.getAttribute(name);
      if (value && value.toLowerCase() !== "none") return true;
    }
    if (node === stop) break;
  }
  return false;
}

function sampleCandidatePoints(element: SVGGraphicsElement, isText: boolean): { x: number; y: number }[] | null {
  const box = element.getBBox();
  const ctm = element.getScreenCTM();
  if (!ctm || (box.width <= 0 && box.height <= 0)) return null;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const local: [number, number][] = isText || box.width >= box.height
    ? [[cx, cy], [box.x, cy], [box.x + box.width, cy]]
    : [[cx, cy], [cx, box.y], [cx, box.y + box.height]];
  return local.map(([x, y]) => ({
    x: ctm.a * x + ctm.c * y + ctm.e,
    y: ctm.b * x + ctm.d * y + ctm.f,
  }));
}

function findTikzInkOnLight(
  svg: SVGSVGElement,
  elements: readonly SVGElement[],
  protectedElements: ReadonlySet<Element>,
  inherited: (element: Element, name: string, fallback: string) => string,
  parser: CSSStyleDeclaration,
): Set<Element> {
  const onLightFill = new Set<Element>();
  if (typeof document === "undefined" || !document.body || typeof DOMMatrix === "undefined" || typeof DOMPoint === "undefined") {
    return onLightFill;
  }

  let colorContext: CanvasRenderingContext2D | null | undefined;
  const colorCache = new Map<string, Rgba | null>();
  const parseRgbaString = (value: string): Rgba | null => {
    const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(value);
    if (rgb) return { r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]), a: rgb[4] !== undefined ? Number(rgb[4]) : 1 };
    const hex = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(value);
    if (hex) return { r: parseInt(hex[1]!, 16), g: parseInt(hex[2]!, 16), b: parseInt(hex[3]!, 16), a: 1 };
    return null;
  };
  const parseColor = (raw: string): Rgba | null => {
    const key = raw.trim().toLowerCase();
    if (colorCache.has(key)) return colorCache.get(key)!;
    parser.color = "";
    parser.color = raw;
    const parsed = parser.color;
    let result: Rgba | null = null;
    if (parsed === "transparent") result = { r: 0, g: 0, b: 0, a: 0 };
    else if (parsed === "black") result = { r: 0, g: 0, b: 0, a: 1 };
    else if (parsed === "white") result = { r: 255, g: 255, b: 255, a: 1 };
    else if (parsed) {
      result = parseRgbaString(parsed);
      if (!result) {
        if (colorContext === undefined) colorContext = document.createElement("canvas").getContext("2d");
        if (colorContext) {
          colorContext.fillStyle = raw;
          result = parseRgbaString(String(colorContext.fillStyle));
        }
      }
    }
    colorCache.set(key, result);
    return result;
  };
  const isNeutralBlack = (paint: string): boolean => {
    const rgb = parseColor(paint);
    return rgb !== null && rgb.r === 0 && rgb.g === 0 && rgb.b === 0 && rgb.a === 1;
  };
  const effectiveFillOpacity = (element: Element): number | null => {
    let opacity = 1;
    for (let node: Element | null = element; node; node = node.parentElement) {
      const raw = node.getAttribute("opacity");
      if (raw !== null) {
        const parsed = parseOpacity(raw);
        if (parsed === null) return null;
        opacity *= parsed;
      }
      if (node === svg) break;
    }
    const fillOpacity = parseOpacity(inherited(element, "fill-opacity", "1"));
    if (fillOpacity === null) return null;
    return opacity * fillOpacity;
  };

  const hasCandidateFill = elements.some(element => {
    if (protectedElements.has(element) || element.closest(NON_RENDERED_ANCESTORS)) return false;
    const fill = element.getAttribute("fill")?.trim();
    return Boolean(fill && fill.toLowerCase() !== "none" && !isNeutralBlack(fill));
  });
  if (!hasCandidateFill) return onLightFill;

  // Measuring getBBox/getScreenCTM/isPointInFill requires layout. Attach a
  // detached SVG synchronously off-screen and restore its exact original state
  // before returning so nothing paints, leaks to AT, or mutates caller trees.
  const originalParent = svg.parentNode;
  const originalNextSibling = svg.nextSibling;
  let probe: HTMLDivElement | null = null;
  try {
    if (!svg.isConnected) {
      probe = document.createElement("div");
      probe.setAttribute("aria-hidden", "true");
      probe.setAttribute("inert", "");
      probe.style.cssText = "position:fixed;left:-99999px;top:-99999px;visibility:hidden;pointer-events:none;";
      probe.append(svg);
      document.body.append(probe);
    }
    const layers: PaintLayer[] = [];
    let hasLightLayer = false;
    const isPointOnLightFill = (pt: { x: number; y: number }): boolean => {
      for (let i = layers.length - 1; i >= 0; i--) {
        const layer = layers[i]!;
        if (pt.x < layer.minX || pt.x > layer.maxX || pt.y < layer.minY || pt.y > layer.maxY) continue;
        if (layer.kind === "use") return false;
        if (layer.inv === undefined) {
          try {
            const inv = layer.ctm.inverse();
            layer.inv = Number.isFinite(inv.a) && Number.isFinite(inv.d) ? inv : null;
          } catch {
            layer.inv = null;
          }
        }
        if (!layer.inv) continue;
        const lx = layer.inv.a * pt.x + layer.inv.c * pt.y + layer.inv.e;
        const ly = layer.inv.b * pt.x + layer.inv.d * pt.y + layer.inv.f;
        if (layer.shape.isPointInFill(new DOMPoint(lx, ly))) return layer.light;
      }
      return false;
    };

    for (const element of elements) {
      if (protectedElements.has(element) || element.closest(NON_RENDERED_ANCESTORS)) continue;
      const tag = element.localName;
      if (tag === "use") {
        const rect = element.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) {
          layers.push({ kind: "use", light: false, minX: rect.left - 1e-6, minY: rect.top - 1e-6, maxX: rect.right + 1e-6, maxY: rect.bottom + 1e-6 });
        }
        continue;
      }
      if (tag === "text") {
        if (!hasLightLayer) continue;
        const fillVal = inherited(element, "fill", "#000000").trim();
        if (isNeutralBlack(fillVal)) {
          const points = sampleCandidatePoints(element as unknown as SVGGraphicsElement, true);
          if (points && points.every(isPointOnLightFill)) onLightFill.add(element);
        }
        continue;
      }
      if (SHAPE_TAGS.has(tag)) {
        const geom = element as unknown as SVGGeometryElement;
        const fillVal = inherited(element, "fill", "#000000").trim();
        if (fillVal.toLowerCase() === "none") continue;
        const strokeVal = inherited(element, "stroke", "none").trim();
        if (hasLightLayer && tag !== "polyline" && strokeVal.toLowerCase() === "none" && isNeutralBlack(fillVal)) {
          const points = sampleCandidatePoints(geom, false);
          if (points && points.every(isPointOnLightFill)) onLightFill.add(element);
        }
        const opacity = effectiveFillOpacity(element);
        if (opacity === 0) continue;
        const isUrl = /^url\(/i.test(fillVal);
        const rgb = isUrl
          ? null
          : fillVal.toLowerCase() === TIKZ_BLUE.original
            ? { r: 130, g: 186, b: 255, a: 1 }
            : parseColor(fillVal);
        if (rgb && rgb.a === 0) continue;
        const light = opacity === 1 &&
          rgb !== null &&
          rgb.a === 1 &&
          !isNeutralBlack(fillVal) &&
          !hasAncestorAttribute(element, svg, ["clip-path", "mask"]) &&
          contrastWithBlack(rgb.r, rgb.g, rgb.b) >= MIN_BLACK_CONTRAST;
        if (light) hasLightLayer = true;
        const box = geom.getBBox();
        const ctm = geom.getScreenCTM();
        if (ctm && (box.width > 0 || box.height > 0)) {
          const det = ctm.a * ctm.d - ctm.b * ctm.c;
          if (Number.isFinite(det) && Math.abs(det) > 1e-12) {
            const x0 = box.x, y0 = box.y, x1 = box.x + box.width, y1 = box.y + box.height;
            const px0 = ctm.a * x0 + ctm.c * y0 + ctm.e, py0 = ctm.b * x0 + ctm.d * y0 + ctm.f;
            const px1 = ctm.a * x1 + ctm.c * y0 + ctm.e, py1 = ctm.b * x1 + ctm.d * y0 + ctm.f;
            const px2 = ctm.a * x0 + ctm.c * y1 + ctm.e, py2 = ctm.b * x0 + ctm.d * y1 + ctm.f;
            const px3 = ctm.a * x1 + ctm.c * y1 + ctm.e, py3 = ctm.b * x1 + ctm.d * y1 + ctm.f;
            layers.push({
              kind: "shape", shape: geom, light, ctm,
              minX: Math.min(px0, px1, px2, px3) - 1e-6,
              minY: Math.min(py0, py1, py2, py3) - 1e-6,
              maxX: Math.max(px0, px1, px2, px3) + 1e-6,
              maxY: Math.max(py0, py1, py2, py3) + 1e-6,
            });
          }
        }
      }
    }
  } catch {
    onLightFill.clear();
  } finally {
    if (probe) {
      svg.remove();
      if (originalParent) originalParent.insertBefore(svg, originalNextSibling);
      probe.remove();
    }
  }
  return onLightFill;
}

/** Theme only a freshly sanitized tree. No model-authored CSS is admitted.
 * Apart from the narrow TikZ highlight correction and neutral black TikZ text
 * or stroke-less shapes over opaque light fills, colored paint, white fills,
 * opacity and structural masking remain intact.
 * TikZ gradients/patterns are intentional artwork, not ordinary neutral ink;
 * SMILES gradients instead carry the bond/atom palette and must follow its ink.
 */
export function prepareInk(svg: SVGSVGElement, language: Language): void {
  const elements = [svg, ...svg.querySelectorAll<SVGElement>("*")];
  const protectedElements = new Set<Element>();
  function inherited(element: Element, name: string, fallback: string): string {
    for (let node: Element | null = element; node; node = node.parentElement) {
      const value = node.getAttribute(name);
      if (!value || ["inherit", "unset"].includes(value.toLowerCase())) continue;
      if (value.toLowerCase() === "currentcolor") {
        if (name === "color") continue;
        return inherited(element, "color", "#000000");
      }
      return value.toLowerCase() === "initial" ? fallback : value;
    }
    return fallback;
  }
  // Capture all original inherited paints BEFORE modifying any ancestor. Mask
  // luminance must not change when visible ink follows theme Text. Freezing
  // paint-server inheritance also preserves authored gradients and patterns.
  const protectedRoots = elements.filter(element => element.localName === "mask" ||
    (language !== "smiles" && ["linearGradient", "radialGradient", "pattern"].includes(element.localName)))
    .map(element => ({ element, color: inherited(element, "color", "#000000"), fill: inherited(element, "fill", "#000000"), stroke: inherited(element, "stroke", "none") }));
  for (const { element, color, fill, stroke } of protectedRoots) {
    protectedElements.add(element);
    for (const child of element.querySelectorAll("*")) protectedElements.add(child);
    element.setAttribute("color", color);
    // currentColor needs the frozen original color, not the transcript ink.
    if (!element.hasAttribute("fill")) element.setAttribute("fill", fill);
    if (!element.hasAttribute("stroke")) element.setAttribute("stroke", stroke);
    for (const neutral of NEUTRALS) element.style.setProperty(neutral.variable, neutral.original);
    if (language === "tikz") {
      element.style.setProperty(TIKZ_BLUE.variable, TIKZ_BLUE.original);
      element.style.setProperty(INK_ON_LIGHT.variable, INK_ON_LIGHT.original);
    }
  }
  const parser = document.createElement("span").style;
  const palette = language === "smiles" ? NEUTRALS : NEUTRALS.slice(0, 1);
  const onLightFill = language === "tikz"
    ? findTikzInkOnLight(svg, elements, protectedElements, inherited, parser)
    : new Set<Element>();
  for (const element of elements) {
    if (protectedElements.has(element)) continue;
    const useInkOnLight = onLightFill.has(element) ||
      (element.localName === "tspan" && element.parentElement !== null && onLightFill.has(element.parentElement));
    for (const attribute of ["fill", "stroke", "color", "stop-color"]) {
      const paint = element.getAttribute(attribute);
      if (!paint) continue;
      if (language === "tikz" && (attribute === "fill" || attribute === "stroke") && paint.toLowerCase() === TIKZ_BLUE.original) {
        element.setAttribute(attribute, `var(${TIKZ_BLUE.variable})`);
        continue;
      }
      parser.color = ""; parser.color = paint;
      const canonical = parser.color === "black" ? "rgb(0, 0, 0)" : parser.color;
      const neutral = palette.find(entry => entry.color === canonical);
      if (neutral) {
        element.setAttribute(
          attribute,
          attribute === "fill" && useInkOnLight ? `var(${INK_ON_LIGHT.variable})` : `var(${neutral.variable})`,
        );
      }
    }
    if (onLightFill.has(element)) element.setAttribute("fill", `var(${INK_ON_LIGHT.variable})`);
  }
  // SVG's implicit fill is black, regardless of inherited CSS color.
  if (!svg.hasAttribute("fill")) svg.setAttribute("fill", "var(--rich-code-blocks-black)");
}
