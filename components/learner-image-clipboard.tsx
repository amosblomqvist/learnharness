"use client";

import { useLayoutEffect, useReducer, useState } from "react";
import { XIcon } from "lucide-react";
import { claimClipboardImages, ClipboardImageDraft, type ClipboardImage } from "./clipboard-images";
import type { CaptureClipboardSubmission } from "./plugin-submission-adapters";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { useSessionMermaid } from "./session-overlay";
import { useI18n } from "@/components/i18n-provider";

/** Native field owners choose the draft lifetime; the hook only binds the
 * eligible editor, rendering and acknowledgment to that draft. */
export function useLearnerImageClipboard(enabled: boolean, owner?: ClipboardImageDraft, onRemove?: () => void) {
	const controller = useOptionalInteractionLayers();
	const [local] = useState(() => new ClipboardImageDraft());
	const draft = owner ?? local;
	const [, refresh] = useReducer(n => n + 1, 0);
	const [hidden, setHidden] = useState<{ draft: ClipboardImageDraft; ids: ReadonlySet<number> }>();
	const captureFrom = (source: ClipboardImageDraft): ReturnType<CaptureClipboardSubmission> => {
		const captured = source.capture(refresh);
		const preview = { draft: source, ids: captured.ids };
		const restore = () => setHidden(current => current === preview ? undefined : current);
		return {
			files: captured.files,
			// Retain the original order, full attachment budget and opening
			// handoff until the ACK. A refusal just shows the originals again.
			hide: () => { if (captured.files.length) setHidden(preview); },
			restore,
			accepted: () => { captured.accepted(); restore(); },
		};
	};
	return {
		images: hidden?.draft === draft ? draft.images.filter(image => !hidden.ids.has(image.id)) : draft.images,
		notice: draft.notice,
		capture: () => captureFrom(draft),
		captureFrom,
		remove: (id: number) => { draft.remove(new Set([id])); onRemove?.(); refresh(); },
		onPasteImages(event: ClipboardEvent) {
			if (enabled && isInteractionScopeEligible(event.currentTarget as HTMLElement, controller)) {
				claimClipboardImages(event, files => { draft.add(files); refresh(); });
			}
		},
	};
}

function ClipboardThumbnail({ image, label, remove }: { image: ClipboardImage; label: string; remove(): void }) {
	const { t } = useI18n();
	const preview = useSessionMermaid()?.openImage;
	const [url, setUrl] = useState("");
	useLayoutEffect(() => {
		const next = URL.createObjectURL(image.file);
		setUrl(next);
		return () => URL.revokeObjectURL(next);
	}, [image.file]);
	// eslint-disable-next-line @next/next/no-img-element -- An unsent local object URL is only available in this browser.
	const thumbnail = url && <img src={url} alt={label} className="size-full object-contain" draggable={false} />;
	return <li className="relative h-16 w-20 shrink-0 overflow-hidden rounded-lg border bg-background">
		{preview ? <button type="button" className="block size-full cursor-zoom-in" aria-label={t("common.previewItem", { label })} onClick={event => {
			const image = event.currentTarget.querySelector("img");
			if (image?.naturalWidth && image.naturalHeight) preview({ src: url, width: image.naturalWidth, height: image.naturalHeight });
		}}>{thumbnail}</button> : thumbnail}
		<button type="button" aria-label={t("common.removeItem", { label })} onClick={remove}
			className="absolute top-0.5 right-0.5 grid size-6 place-items-center rounded-md border bg-card hover:bg-accent">
			<XIcon className="size-3.5" aria-hidden="true" />
		</button>
	</li>;
}

export type LearnerImageClipboard = ReturnType<typeof useLearnerImageClipboard>;

export function LearnerImageStrip({ clipboard }: { clipboard: LearnerImageClipboard }) {
	const { t } = useI18n();
	return <>
		{clipboard.images.length > 0 && <ul aria-label={t("common.imagesToSend")} data-testid="pending-images" className="flex min-w-0 gap-2 overflow-x-auto px-2 pt-2">
			{clipboard.images.map((image, index) => <ClipboardThumbnail key={image.id} image={image} label={image.file.name || t("common.pastedImage", { index: index + 1 })} remove={() => clipboard.remove(image.id)} />)}
		</ul>}
		{clipboard.notice && <p role="status" className="px-2 pt-1 text-xs text-muted-foreground">{clipboard.notice}</p>}
	</>;
}
