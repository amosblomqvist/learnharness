/**
 * In-memory handover of images pasted into a draft/home composer to the new
 * chat that sends the opening message. Files cannot live in sessionStorage
 * (size, serialization), so they ride the same-tab navigation in memory; a
 * reload before the first send drops them and the text draft is restored.
 */
export const OPENING_IMAGE_ONLY_PROMPT = "See the attached image.";

const pending = new Map<string, File[]>();

export function stashOpeningImages(id: string, files: readonly File[]): void {
	if (files.length) pending.set(id, [...files]);
}

export function peekOpeningImages(id: string): File[] {
	return pending.get(id) ?? [];
}

export function clearOpeningImages(id: string): void {
	pending.delete(id);
}

/** `/chat/<id>` → `<id>` */
export function chatIdOfTarget(target: string): string {
	return target.split("/").filter(Boolean).pop() ?? "";
}
