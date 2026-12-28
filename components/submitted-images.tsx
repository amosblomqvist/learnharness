"use client";

import { useTranslate } from "./language.ts";
import { useState } from "react";
import type { ImageContent } from "@earendil-works/pi-ai";
import { useSessionMermaid } from "./session-overlay";

// Use session prose metrics, not the compact labels surrounding thinking/images.
const previewSize = "calc(var(--lh-prose-size) * var(--lh-prose-leading) * 5)";

/** Explicit native image data only. Paths are never interpreted here. */
export function SubmittedImages({ images, labels }: { images?: readonly Readonly<ImageContent>[]; labels?: readonly string[] }) {
	if (!images?.length) return null;
	return <div className="w-full space-y-3" data-testid="submitted-images">
		{images.map((image, index) => <ImagePreview key={index} image={image} label={labels?.[index]} />)}
	</div>;
}

function ImagePreview({ image, label }: { image: Readonly<ImageContent>; label?: string }) {
	const tr = useTranslate();
	const viewer = useSessionMermaid();
	const [failedSource, setFailedSource] = useState<string>();
	const src = `data:${image.mimeType};base64,${image.data}`;
	// Shape checks cannot guarantee the browser can decode a saved raster.
	if (failedSource === src) return null;
	const preview = (
		// Native accepted bytes have no remote optimization or re-encoding.
		// eslint-disable-next-line @next/next/no-img-element
		<img src={src} alt={label ?? "Submitted image"} draggable={false} onError={() => setFailedSource(src)}
			className="block h-auto max-w-full opacity-100" style={{ maxHeight: previewSize, maxWidth: `min(100%, ${previewSize})` }} />
	);
	return <figure className="mx-auto my-3 w-fit max-w-full">
		{viewer?.openImage ? <button type="button" className="block max-w-full cursor-zoom-in" aria-label={label ? `Open ${label} fullscreen` : tr("Open submitted image fullscreen")}
			onClick={event => {
				const element = event.currentTarget.querySelector("img");
				if (element?.naturalWidth && element.naturalHeight) viewer.openImage?.({
					src, width: element.naturalWidth, height: element.naturalHeight, label, opener: event.currentTarget,
				});
			}}>{preview}</button> : preview}
		{label && <figcaption className="mt-1 break-all text-center text-xs text-muted-foreground">{label}</figcaption>}
	</figure>;
}
