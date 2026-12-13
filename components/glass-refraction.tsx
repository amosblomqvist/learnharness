"use client";

import { useEffect, useState } from "react";
import { GLASS_LENS_ID_PREFIX, type GlassLens, glassLensFor, glassHighlightPixels, glassLensKey, glassLensPixels } from "@/src/core";

// Only Chromium (and so Electron) accepts an SVG filter in backdrop-filter;
// Firefox and Safari drop the whole declaration. app/glass.css applies the
// lens only under [data-refract], set here for Chromium alone.
const IS_CHROMIUM = (): boolean =>
	"userAgentData" in navigator &&
	((navigator as Navigator & { userAgentData?: { brands: { brand: string }[] } }).userAgentData?.brands ?? []).some(
		(b) => b.brand === "Chromium",
	);

/** Surfaces that refract: every glass surface but the scrim, dock and edge. */
const LENS_SURFACES =
	'[data-glass="panel"], [data-glass="control"], [data-glass="field"], [data-glass="sidebar"], .lh-surface-floating, .lh-surface-raised';

interface LensFilter {
	readonly lens: GlassLens;
	readonly href: string;
	readonly highlight: string;
}

function pixelsHref(lens: GlassLens, pixels: Uint8ClampedArray): string {
	const canvas = document.createElement("canvas");
	canvas.width = lens.width;
	canvas.height = lens.height;
	const ctx = canvas.getContext("2d");
	if (!ctx) return "";
	ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels), lens.width, lens.height), 0, 0);
	return canvas.toDataURL();
}

function lensFilter(lens: GlassLens): LensFilter {
	return { lens, href: pixelsHref(lens, glassLensPixels(lens)), highlight: pixelsHref(lens, glassHighlightPixels(lens)) };
}

function lensOf(el: HTMLElement): GlassLens | null {
	const w = el.offsetWidth;
	const h = el.offsetHeight;
	if (w < 1 || h < 1) return null;
	return glassLensFor(w, h, parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0);
}

/**
 * Each glass surface gets a displacement map for its own size and corner
 * radius (src/core/glass-refraction.ts). Surfaces are found as they mount
 * and measured as they resize; each carries its filter in --lh-glass-lens,
 * set once the filter is in the document. Filters nobody uses are dropped.
 */
export default function GlassRefraction() {
	const [filters, setFilters] = useState<ReadonlyMap<string, LensFilter>>(new Map());
	const [wanted, setWanted] = useState<ReadonlyMap<HTMLElement, string>>(new Map());

	useEffect(() => {
		if (!IS_CHROMIUM()) return;
		const root = document.documentElement;
		root.dataset.refract = "";
		const lenses = new Map<HTMLElement, GlassLens>();
		const observed = new WeakSet<Element>();
		let frame = 0;
		let rescan = false;

		const publish = () => {
			frame = 0;
			if (rescan) {
				rescan = false;
				if (root.dataset.style === "glass") {
					for (const el of document.querySelectorAll<HTMLElement>(LENS_SURFACES)) {
						if (observed.has(el)) continue;
						observed.add(el);
						resize.observe(el);
					}
				}
			}
			for (const el of lenses.keys()) if (!el.isConnected) lenses.delete(el);
			const snapshot = [...lenses].map(([el, lens]) => [el, lens, glassLensKey(lens)] as const);
			setWanted(new Map(snapshot.map(([el, , key]) => [el, key])));
			setFilters((prev) => {
				const next = new Map<string, LensFilter>();
				for (const [, lens, key] of snapshot) {
					if (!next.has(key)) next.set(key, prev.get(key) ?? lensFilter(lens));
				}
				return next;
			});
		};
		const schedule = () => {
			if (!frame) frame = requestAnimationFrame(publish);
		};

		const resize = new ResizeObserver((entries) => {
			for (const { target } of entries) {
				const el = target as HTMLElement;
				const lens = lensOf(el);
				if (lens) lenses.set(el, lens);
				else lenses.delete(el);
			}
			schedule();
		});
		// Mutations only mark a rescan; the query runs once per frame.
		const scan = () => {
			rescan = true;
			schedule();
		};
		const mutations = new MutationObserver(scan);
		mutations.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "data-glass"] });
		const style = new MutationObserver(scan);
		style.observe(root, { attributes: true, attributeFilter: ["data-style"] });
		scan();

		return () => {
			mutations.disconnect();
			style.disconnect();
			resize.disconnect();
			if (frame) cancelAnimationFrame(frame);
			delete root.dataset.refract;
		};
	}, []);

	// Point each surface at its filter once that filter has rendered.
	useEffect(() => {
		for (const [el, key] of wanted) {
			if (filters.has(key)) el.style.setProperty("--lh-glass-lens", `url(#${GLASS_LENS_ID_PREFIX}${key})`);
		}
	}, [wanted, filters]);

	return (
		<svg aria-hidden width="0" height="0" style={{ position: "absolute" }} colorInterpolationFilters="sRGB">
			{[...filters].map(([key, { lens, href, highlight }]) => (
				<filter key={key} id={`${GLASS_LENS_ID_PREFIX}${key}`} filterUnits="objectBoundingBox" x="0" y="0" width="1" height="1">
					<feImage href={href} preserveAspectRatio="none" result="map" />
					<feDisplacementMap in="SourceGraphic" in2="map" scale={lens.scale} xChannelSelector="R" yChannelSelector="G" result="bent" />
					{/* The highlight arc, scaled by the theme's strength
					    (flood-opacity, set in app/glass.css), laid over the
					    bent backdrop. */}
					<feImage href={highlight} preserveAspectRatio="none" result="arc" />
					<feFlood className="lh-glass-specular" floodColor="white" result="light" />
					<feComposite in="light" in2="arc" operator="in" result="lit" />
					<feComposite in="lit" in2="bent" operator="over" />
				</filter>
			))}
		</svg>
	);
}
