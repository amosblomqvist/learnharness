"use client";

import { useCallback, useRef, useState } from "react";
import type { ImageContent } from "@earendil-works/pi-ai";
import { XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { draftImage, type DraftImage } from "@/components/pasted-images";
import { useSessionMermaid } from "./session-overlay";

const NO_IMAGES: readonly DraftImage[] = [];

export interface DraftImages {
	images: readonly DraftImage[];
	/** The current list for a send that reads after an await (never a stale closure). */
	read(): readonly DraftImage[];
	/** Pasted images join the end of the list. */
	add(images: readonly ImageContent[]): void;
	remove(id: string): void;
	/** Drop the entries a send took; images pasted since stay. */
	removeSent(sent: readonly DraftImage[]): void;
	replace(images: readonly DraftImage[]): void;
}

/** An editor's pasted images that are not sent yet. Memory only, like the
 *  text draft beside them. */
export function useDraftImages(initial: readonly DraftImage[] = NO_IMAGES): DraftImages {
	const [images, setImages] = useState<readonly DraftImage[]>(initial);
	const mirror = useRef(images);
	const replace = useCallback((next: readonly DraftImage[]) => {
		mirror.current = next;
		setImages(next);
	}, []);
	const read = useCallback(() => mirror.current, []);
	const add = useCallback((pasted: readonly ImageContent[]) => {
		if (pasted.length > 0) replace([...mirror.current, ...pasted.map(draftImage)]);
	}, [replace]);
	const remove = useCallback((id: string) => {
		replace(mirror.current.filter((entry) => entry.id !== id));
	}, [replace]);
	const removeSent = useCallback((sent: readonly DraftImage[]) => {
		if (sent.length === 0) return;
		const ids = new Set(sent.map((entry) => entry.id));
		replace(mirror.current.filter((entry) => !ids.has(entry.id)));
	}, [replace]);
	return { images, read, add, remove, removeSent, replace };
}

/**
 * The pasted images of one editor, above its text: a row of small square
 * thumbnails that wraps, each with a remove button. Inside a session a
 * thumbnail opens the image fullscreen (the submitted images' viewer).
 */
export function DraftImageStrip({ images, onRemove, className }: {
	images: readonly DraftImage[];
	onRemove: (id: string) => void;
	className?: string;
}) {
	const viewer = useSessionMermaid();
	if (images.length === 0) return null;
	return (
		<ul aria-label="Images to send" data-testid="draft-images" className={cn("flex flex-wrap gap-1.5", className)}>
			{images.map((entry, index) => {
				const src = `data:${entry.image.mimeType};base64,${entry.image.data}`;
				const thumbnail = (
					// Pasted bytes as they are: no remote optimization or re-encoding.
					// eslint-disable-next-line @next/next/no-img-element
					<img src={src} alt={`Pasted image ${index + 1}`} draggable={false} className="size-full object-cover" />
				);
				return (
					<li key={entry.id} data-testid="draft-image" className="relative size-14 shrink-0 overflow-hidden rounded-lg border border-border/70 bg-background/60">
						{viewer?.openImage ? (
							<button
								type="button"
								aria-label={`Open pasted image ${index + 1} fullscreen`}
								className="block size-full cursor-zoom-in"
								onClick={(event) => {
									const element = event.currentTarget.querySelector("img");
									if (element?.naturalWidth && element.naturalHeight) viewer.openImage?.({ src, width: element.naturalWidth, height: element.naturalHeight });
								}}
							>
								{thumbnail}
							</button>
						) : thumbnail}
						<button
							type="button"
							aria-label={`Remove pasted image ${index + 1}`}
							data-testid="draft-image-remove"
							onClick={() => onRemove(entry.id)}
							className="absolute right-0.5 top-0.5 flex size-4 items-center justify-center rounded-full bg-background/90 text-muted-foreground shadow-sm transition-colors hover:text-foreground"
						>
							<XIcon className="size-3" aria-hidden />
						</button>
					</li>
				);
			})}
		</ul>
	);
}
