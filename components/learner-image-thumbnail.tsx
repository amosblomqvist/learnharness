"use client";

import type { ReactNode } from "react";
import { useSessionMermaid } from "./session-overlay";

/** The one look for an image the learner sends: the pending strip and the
 * submitted record both render it, so sending never changes the picture. */
export function LearnerImageThumbnail({ src, alt, openLabel, onError, children }: {
	src: string; alt: string; openLabel: string; onError?: () => void; children?: ReactNode;
}) {
	const openImage = useSessionMermaid()?.openImage;
	// Unsent object URLs and native accepted bytes have no remote optimization.
	// eslint-disable-next-line @next/next/no-img-element
	const thumbnail = src && <img src={src} alt={alt} className="size-full object-contain" draggable={false} onError={onError} />;
	return <li className="relative h-16 w-20 shrink-0 overflow-hidden rounded-lg border bg-background">
		{openImage ? <button type="button" className="block size-full cursor-zoom-in" aria-label={openLabel} onClick={event => {
			const image = event.currentTarget.querySelector("img");
			if (image?.naturalWidth && image.naturalHeight) openImage({ src, width: image.naturalWidth, height: image.naturalHeight, opener: event.currentTarget });
		}}>{thumbnail}</button> : thumbnail}
		{children}
	</li>;
}
