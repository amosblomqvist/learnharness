import { tex, dvi2svg, BrowserResourceLoader } from "isomorphic-tikzjax";
import { checkSource, checkSvgSize } from "./contract.ts";
import { prepareTexSource } from "./tex-source.ts";
import { texErrorMessage } from "./tex-diagnostics.ts";

const worker = globalThis as unknown as {
  onmessage: ((event: MessageEvent<{ id: number; source: string; resourcesUrl: string }>) => void) | null;
  postMessage(value: unknown): void;
};
let loader: BrowserResourceLoader | undefined;
let resourceUrl: string | undefined;
worker.onmessage = async ({ data }) => {
  try {
    checkSource("tikz", data.source);
    // Always use the plugin's explicit local resource root, never the package CDN default.
    const url = new URL(data.resourcesUrl);
    if (url.origin !== new URL(import.meta.url).origin) throw new Error("TeX resources must be local plugin assets.");
    if (!loader || resourceUrl !== url.href) { resourceUrl = url.href; loader = new BrowserResourceLoader(url.href); }
    // Fetch the engine before the compile deadline starts. The package list is
    // loaded by asking for any file; a miss is expected and a failed download
    // is retried, and reported, by the compile below.
    await loader.preload();
    await loader.loadTexFile("tikz.sty").catch(() => undefined);
    worker.postMessage({ id: data.id, phase: "compiling" });
    const dvi = await tex(prepareTexSource(data.source), { showConsole: false }, loader);
    // The library's DOM parse is NOT a sanitizer. Our main-thread static SVG
    // rebuilder is the only admission path to the page. No DOM/SVGO runs here.
    const raw = await dvi2svg(dvi, { disableSanitize: true, embedFontCss: false });
    // This pinned DVI writer omits the single outer closing SVG tag (its usual
    // HTML parser repairs it). Close only that known fragment shape, then use
    // strict inert XML parsing in our sanitizer; never parse generated HTML.
    const svg = /^<svg\b/.test(raw) && (raw.match(/<svg\b/g) ?? []).length === 1 && !/<\/svg\s*>/.test(raw) ? raw + "</svg>" : raw;
    checkSvgSize(svg);
    worker.postMessage({ id: data.id, svg });
  } catch (error) {
    worker.postMessage({ id: data.id, error: texErrorMessage(error, data.source) });
  }
};
