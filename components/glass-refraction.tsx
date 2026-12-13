"use client";

import { Fragment, useEffect } from "react";
import { GLASS_REFRACT_FILTER_ID, glassChannelScales, glassDisplacementMapHref } from "@/src/core";

// Only Chromium (and so Electron) accepts an SVG filter in backdrop-filter;
// Firefox and Safari drop the whole declaration. app/glass.css applies the
// url() chain only under [data-refract], set here for Chromium alone.
const IS_CHROMIUM = (): boolean =>
	"userAgentData" in navigator &&
	((navigator as Navigator & { userAgentData?: { brands: { brand: string }[] } }).userAgentData?.brands ?? []).some(
		(b) => b.brand === "Chromium",
	);

const SCALES = glassChannelScales();
const CHANNELS: readonly (readonly [string, string])[] = [
	["r", "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0"],
	["g", "0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0"],
	["b", "0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0"],
];

export default function GlassRefraction() {
	useEffect(() => {
		if (!IS_CHROMIUM()) return;
		document.documentElement.dataset.refract = "";
		return () => {
			delete document.documentElement.dataset.refract;
		};
	}, []);
	return (
		<svg aria-hidden width="0" height="0" style={{ position: "absolute" }} colorInterpolationFilters="sRGB">
			<filter id={GLASS_REFRACT_FILTER_ID} filterUnits="objectBoundingBox" x="0" y="0" width="1" height="1">
				<feImage href={glassDisplacementMapHref()} preserveAspectRatio="none" result="map" />
				{/* Each channel bends by its own scale (dispersion); the three
				    are split out and added back, so the fringe only shows
				    where the map displaces, at the bezel. */}
				{CHANNELS.map(([name, matrix], i) => (
					<Fragment key={name}>
						<feDisplacementMap in="SourceGraphic" in2="map" scale={SCALES[i]} xChannelSelector="R" yChannelSelector="G" result={`d${name}`} />
						<feColorMatrix in={`d${name}`} type="matrix" values={matrix} result={name} />
					</Fragment>
				))}
				<feBlend in="r" in2="g" mode="screen" result="rg" />
				<feBlend in="rg" in2="b" mode="screen" />
			</filter>
		</svg>
	);
}
