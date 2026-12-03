import type { DraftImage } from "./pasted-images";

/**
 * Same-tab handover of a new session's full opening text. Never put the
 * message in the navigation URL: long query payloads can be rejected before
 * the chat page loads. Storage is required for automatic delivery, not an
 * optional best-effort side effect of navigating away from the source draft.
 *
 * Pasted images ride in memory beside the stored text (storage is too small
 * for them): the route change keeps them, a reload does not. The stored
 * entry records how many there were, so an image-only opening is still one.
 */
export const OPENING_PROMPT_FAILURE = "Couldn’t open the session. Your message is still here. Try sending again.";

export interface OpeningPrompt {
	text: string;
	/** Written BEFORE sending. A later mount restores a draft, never reposts. */
	attempted: boolean;
	/** How many pasted images the opening carries (absent: none). */
	images?: number;
}

const keyFor = (id: string) => `lh.openingPrompt.${id}`;
const openingImages = new Map<string, readonly DraftImage[]>();

export function stashOpeningPrompt(id: string, text: string, attempted = false, images: readonly DraftImage[] = []): boolean {
	try {
		const value = JSON.stringify({ text, attempted, ...(images.length > 0 ? { images: images.length } : {}) } satisfies OpeningPrompt);
		// Catch both the storage getter and its methods (quota/security errors).
		const storage = globalThis.sessionStorage;
		storage.setItem(keyFor(id), value);
		if (storage.getItem(keyFor(id)) !== value) return false;
		if (images.length > 0) openingImages.set(id, images);
		else openingImages.delete(id);
		return true;
	} catch {
		return false;
	}
}

/** The opening's pasted images, while this page load still has them. */
export function readOpeningImages(id: string): readonly DraftImage[] {
	return openingImages.get(id) ?? [];
}

export function readOpeningPromptEntry(id: string): OpeningPrompt | undefined {
	try {
		const value = globalThis.sessionStorage.getItem(keyFor(id));
		if (!value) return undefined;
		try {
			const entry: unknown = JSON.parse(value);
			if (entry && typeof entry === "object" && "text" in entry && typeof entry.text === "string" &&
				"attempted" in entry && typeof entry.attempted === "boolean") {
				const images = "images" in entry && typeof entry.images === "number" && Number.isSafeInteger(entry.images) && entry.images > 0 ? entry.images : 0;
				if (entry.text.length > 0 || images > 0) return { text: entry.text, attempted: entry.attempted, ...(images > 0 ? { images } : {}) };
			}
		} catch { /* Old raw-text stashes have no proof that sending never began. */ }
		return { text: value, attempted: true };
	} catch {
		return undefined;
	}
}

export function readOpeningPrompt(id: string): string | undefined {
	return readOpeningPromptEntry(id)?.text;
}

export function clearOpeningPrompt(id: string): boolean {
	openingImages.delete(id);
	try {
		globalThis.sessionStorage.removeItem(keyFor(id));
		return true;
	} catch {
		// Canonical conversation/acknowledgment remains the truth. A later
		// mount with real conversation can try cleanup again; never crash it.
		return false;
	}
}
