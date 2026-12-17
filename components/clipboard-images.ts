import { isSubmissionImageMimeType } from "@/src/core";
import { MAX_IMPORT_BODY_BYTES } from "@/lib/notes-import-limits";
import type { CaptureClipboardSubmission } from "./plugin-submission-adapters";

/** Clipboard files and items can expose the same native file through separate
 * JS wrappers. Keep one copy across the two lists and preserve repeats within
 * a list when the learner actually copied the same image more than once. */
export function claimClipboardImages(event: ClipboardEvent, receive?: (files: File[]) => void): boolean {
	const transfer = event.clipboardData;
	if (!receive || event.defaultPrevented || !transfer) return false;
	const files = Array.from(transfer.files ?? []).filter(file => file.type.startsWith("image/"));
	const key = (file: File) => JSON.stringify([file.name, file.size, file.type]);
	const remainingMatches = new Map<string, number>();
	for (const file of files) {
		const signature = key(file);
		remainingMatches.set(signature, (remainingMatches.get(signature) ?? 0) + 1);
	}
	for (const item of Array.from(transfer.items ?? [])) {
		if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
		let file = item.getAsFile();
		if (!file) continue;
		if (!file.type) file = new File([file], file.name, { type: item.type, lastModified: file.lastModified });
		const signature = key(file);
		const matches = remainingMatches.get(signature) ?? 0;
		if (matches) remainingMatches.set(signature, matches - 1);
		else files.push(file);
	}
	if (!files.length) return false;
	event.preventDefault();
	receive(files);
	return true;
}

export type ClipboardImage = { id: number; file: File };

/** In-memory only, owned alongside the eligible field's existing text draft.
 * Preview URLs belong to the mounted thumbnails, not to this draft. */
export class ClipboardImageDraft {
	images: ClipboardImage[] = [];
	notice = "";
	private nextId = 0;

	add(files: readonly File[]) {
		const next = [...this.images];
		// The existing Next proxy limit also applies to /api/chat's JSON body.
		// Check encoded size (not just original file size); the final request
		// including other channels is checked after preparation.
		const encodedSize = (file: File) => 4 * Math.ceil(file.size / 3);
		let size = next.reduce((sum, image) => sum + encodedSize(image.file), 0);
		const notices = new Set<string>();
		for (const file of files) {
			if (!file.size || !isSubmissionImageMimeType(file.type)) notices.add("Paste a PNG, JPEG, WebP, or GIF image.");
			else if (size + encodedSize(file) >= MAX_IMPORT_BODY_BYTES) notices.add("The pasted images are too large to submit together. Remove an image or paste a smaller one.");
			else { next.push({ id: ++this.nextId, file }); size += encodedSize(file); }
		}
		this.images = next;
		this.notice = [...notices].join(" ");
	}

	remove(ids: ReadonlySet<number>) {
		this.images = this.images.filter(image => !ids.has(image.id));
		this.notice = "";
	}

	capture(onChange: () => void): ReturnType<CaptureClipboardSubmission> {
		const captured = this.images;
		return { files: captured.map(image => image.file), accepted: () => {
			this.remove(new Set(captured.map(image => image.id)));
			onChange();
		} };
	}
}
