"use client";

import { useState } from "react";
import type { ImageContent } from "@earendil-works/pi-ai";
import { LearnerImageThumbnail } from "./learner-image-thumbnail";
import { useSessionMermaid } from "./session-overlay";

// Use session prose metrics, not the compact labels surrounding thinking/images.
const previewSize = "calc(var(--lh-prose-size) * var(--lh-prose-leading) * 5)";

/** Explicit native image data only. Paths are never interpreted here.
 * Without labels these are the learner's own images and keep the look they had
 * before sending; labelled images (READ results) get a captioned figure. */
export function SubmittedImages({ images, labels }: { images?: readonly Readonly<ImageContent>[]; labels?: readonly string[] }) {
	if (!images?.length) return null;
	if (!labels) return <ul aria-label="Submitted images" data-testid="submitted-images" className="mt-2 flex min-w-0 flex-wrap gap-2">
		{images.map((image, index) => <SentImage key={index} image={image} />)}
	</ul>;
	return <div className="w-full space-y-3" data-testid="submitted-images">
		{images.map((image, index) => <LabelledImage key={index} image={image} label={labels[index]!} />)}
	</div>;
}

const imageSource = (image: Readonly<ImageContent>) => `data:${image.mimeType};base64,${image.data}`;

function SentImage({ image }: { image: Readonly<ImageContent> }) {
	const [failedSource, setFailedSource] = useState<string>();
	const src = imageSource(image);
	// Shape checks cannot guarantee the browser can decode a saved raster.
	if (failedSource === src) return null;
	return <LearnerImageThumbnail src={src} alt="Submitted image" openLabel="Open submitted image fullscreen" onError={() => setFailedSource(src)} />;
}

function LabelledImage({ image, label }: { image: Readonly<ImageContent>; label: string }) {
	const viewer = useSessionMermaid();
	const [failedSource, setFailedSource] = useState<string>();
	const src = imageSource(image);
	if (failedSource === src) return null;
	const preview = (
		// Native accepted bytes have no remote optimization or re-encoding.
		// eslint-disable-next-line @next/next/no-img-element
		<img src={src} alt={label} draggable={false} onError={() => setFailedSource(src)}
			className="block h-auto max-w-full opacity-100" style={{ maxHeight: previewSize, maxWidth: `min(100%, ${previewSize})` }} />
	);
	return <figure className="mx-auto my-3 w-fit max-w-full">
		{viewer?.openImage ? <button type="button" className="block max-w-full cursor-zoom-in" aria-label={`Open ${label} fullscreen`}
			onClick={event => {
				const element = event.currentTarget.querySelector("img");
				if (element?.naturalWidth && element.naturalHeight) viewer.openImage?.({
					src, width: element.naturalWidth, height: element.naturalHeight, label, opener: event.currentTarget,
				});
			}}>{preview}</button> : preview}
		<figcaption className="mt-1 break-all text-center text-xs text-muted-foreground">{label}</figcaption>
	</figure>;
}
