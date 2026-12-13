"use client";

import { useEffect } from "react";
import { GLASS_REFRACT_FILTER_ID, GLASS_REFRACT_SCALE, glassDisplacementMapHref } from "@/src/core";

// Only Chromium (and so Electron) accepts an SVG filter in backdrop-filter;
// Firefox and Safari drop the whole declaration. app/glass.css applies the
// url() chain only under [data-refract], set here for Chromium alone.
const IS_CHROMIUM = (): boolean =>
	"userAgentData" in navigator &&
	((navigator as Navigator & { userAgentData?: { brands: { brand: string }[] } }).userAgentData?.brands ?? []).some(
		(b) => b.brand === "Chromium",
	);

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
				<feDisplacementMap in="SourceGraphic" in2="map" scale={GLASS_REFRACT_SCALE} xChannelSelector="R" yChannelSelector="G" />
			</filter>
		</svg>
	);
}
