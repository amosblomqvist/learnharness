"use client";

import { MaximizeIcon } from "lucide-react";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { useSessionMermaid } from "./session-overlay";
import { Hint } from "./ui/hint";

const svgNamespace = "http://www.w3.org/2000/svg";

/** Private Rich Code Blocks markup, not a way for plugins to opt into expansion.
 * Call only after the actual core TikZ mount completed. render.ts puts exactly
 * its static sanitizeSvg result in this wrapper; do not search arbitrary descendants. */
export function completedCoreTikzSvg(container: HTMLElement): SVGSVGElement | null {
	const wrapper = container.firstElementChild;
	if (!wrapper?.matches("div.rich-code-blocks.rich-code-blocks--rendered[data-language='tikz']") ||
		container.childElementCount !== 1 || wrapper.childElementCount !== 1) return null;
	const svg = wrapper.firstElementChild;
	return svg?.localName === "svg" && svg.namespaceURI === svgNamespace && svg.getAttribute("role") === "img" && svg.hasAttribute("viewBox")
		? svg as SVGSVGElement : null;
}

let nextCopy = 0;
const paintRefs = ["fill", "stroke", "color", "stop-color", "clip-path", "mask", "marker-start", "marker-mid", "marker-end"];

/** The trusted core SVG is already sanitized and bounded. Give its existing
 * local references fresh targets without re-parsing TeX or rewriting paint. */
function copyCoreTikzSvg(source: SVGSVGElement, instance: number): SVGSVGElement | null {
	const svg = source.cloneNode(true) as SVGSVGElement;
	const elements = [svg, ...svg.querySelectorAll("*")];
	const ids = new Map<string, string>();
	const prefix = `lh-tikz-focus-${instance}-`;
	for (const el of elements) {
		const id = el.getAttribute("id");
		if (id === null) continue;
		if (ids.has(id)) return null;
		const scoped = prefix + ids.size;
		ids.set(id, scoped);
		el.setAttribute("id", scoped);
	}
	const local = (ref: string) => ref.startsWith("#") ? ids.get(ref.slice(1)) : undefined;
	for (const el of elements) {
		// The core sanitizer normalizes xlink:href to href and SVG paint URLs to url(#id).
		const href = el.getAttribute("href");
		if (href !== null) {
			const id = local(href);
			if (!id) return null;
			el.setAttribute("href", `#${id}`);
		}
		for (const name of paintRefs) {
			const value = el.getAttribute(name);
			if (!value?.startsWith("url(")) continue;
			const id = value.endsWith(")") && local(value.slice(4, -1));
			if (!id) return null;
			el.setAttribute(name, `url(#${id})`);
		}
	}
	return svg;
}

export interface CoreTikzMount {
	container: HTMLElement;
	svg: SVGSVGElement;
	signal: AbortSignal;
}

export function ExpandTikz({ container, svg, signal }: CoreTikzMount) {
	const openTikz = useSessionMermaid()?.openTikz;
	const interactions = useOptionalInteractionLayers();
	if (!openTikz || !interactions || signal.aborted) return null;
	return <Hint label="Open full-screen" side="bottom">
		<button
			type="button"
			aria-label="Expand diagram"
			data-testid="md-tikz-expand"
			className="flex size-6 items-center justify-center rounded-md text-muted-foreground/70 opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/md:opacity-100"
			onClick={({ currentTarget: opener }) => {
				if (signal.aborted || !container.isConnected || completedCoreTikzSvg(container) !== svg || !interactions.isElementEligible(opener)) return;
				const { width, height } = svg.getBoundingClientRect();
				if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
				const instance = ++nextCopy;
				const copy = copyCoreTikzSvg(svg, instance);
				if (copy) openTikz({ instance, svg: copy, width, height, signal, opener });
			}}
		>
			<MaximizeIcon className="size-3.5" />
		</button>
	</Hint>;
}
