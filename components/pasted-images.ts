import type { ImageContent } from "@earendil-works/pi-ai";
import { directoryReferencePath, quoteFilePath, type DraftImage } from "../src/core/index.ts";

export type { DraftImage };

/**
 * Pasting files and images into an editor (PathInput owns the paste event).
 *
 * A pasted file that has a local path becomes a path chip, exactly like a
 * dropped or picked one: the original stays where it is. A pasted image with
 * no path (a screenshot, "Copy image" in a browser) becomes native image data
 * the message carries, in editors that take images. Anything else is not
 * added, and the reason is shown in the drop zone's notice.
 */

/** detail: the notice text. Bubbles from the editor to the content drop zone. */
export const ATTACHMENT_NOTICE_EVENT = "lh:attachment-notice";

export const PASTE_NOTICE = {
	format: "This image format can't be pasted. Use PNG, JPEG, WebP or GIF.",
	field: "Images can't be pasted into this field.",
	noPath: "This file has no local path to attach.",
	unreadable: "Could not read the pasted image.",
} as const;

/** The formats a submission may carry (core/plugin-submissions.ts). */
export type InlineImageType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";
const INLINE_IMAGE_TYPES: ReadonlySet<string> = new Set<InlineImageType>(["image/png", "image/jpeg", "image/webp", "image/gif"]);

export function isInlineImageType(type: string): type is InlineImageType {
	return INLINE_IMAGE_TYPES.has(type);
}

/** The format the bytes really are; the server refuses a declared type that
 *  does not match them. */
export function sniffInlineImageType(bytes: Uint8Array): InlineImageType | null {
	const starts = (signature: readonly number[], offset = 0) => signature.every((byte, index) => bytes[offset + index] === byte);
	if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
	if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
	if (starts([0x47, 0x49, 0x46, 0x38]) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return "image/gif";
	if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
	return null;
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Canonical padded base64 (the submission validator's form). */
export function bytesToBase64(bytes: Uint8Array): string {
	let out = "";
	for (let index = 0; index < bytes.length; index += 3) {
		const a = bytes[index]!, b = bytes[index + 1], c = bytes[index + 2];
		out += BASE64[a >> 2]! + BASE64[((a & 3) << 4) | ((b ?? 0) >> 4)]!
			+ (b === undefined ? "=" : BASE64[((b & 15) << 2) | ((c ?? 0) >> 6)]!)
			+ (c === undefined ? "=" : BASE64[c & 63]!);
	}
	return out;
}

/** A pasted image file as a native image block. Rejects when the file cannot
 *  be read or its bytes are not one of the four formats. */
export async function fileToImageContent(file: Blob): Promise<ImageContent> {
	const bytes = new Uint8Array(await file.arrayBuffer());
	const mimeType = sniffInlineImageType(bytes);
	if (!mimeType) throw new Error(PASTE_NOTICE.unreadable);
	return { type: "image", data: bytesToBase64(bytes), mimeType };
}

let draftImageCount = 0;

/** A draft entry for one image, with a fresh local id. */
export function draftImage(image: ImageContent): DraftImage {
	draftImageCount += 1;
	return { id: `draft-image-${draftImageCount}`, image };
}

/** The native blocks of a draft, in order (detached copies). */
export function imagesOf(drafts: readonly DraftImage[]): ImageContent[] {
	return drafts.map((entry) => ({ ...entry.image }));
}

export interface PastedFiles {
	/** Rooted paths for chips, in clipboard order. */
	paths: string[];
	/** Files to read as inline images, in clipboard order. */
	images: File[];
	/** Why the rest was left out (each reason once). */
	notices: string[];
}

/**
 * Sort pasted files into chips, inline images and refusals.
 *
 *  - a usable local path and an editor that takes paths: a chip (a known
 *    directory gets its trailing separator, like a dropped one);
 *  - no path, one of the four image formats, and an editor that takes
 *    images: an inline image;
 *  - everything else: a notice.
 */
export function classifyPastedFiles(
	files: readonly File[],
	options: {
		/** The desktop bridge's resolver; absent in a browser. */
		resolvePath?: (file: File) => string;
		isDirectory?: (index: number) => boolean;
		acceptsPaths: boolean;
		acceptsImages: boolean;
	},
): PastedFiles {
	const paths: string[] = [];
	const images: File[] = [];
	const notices = new Set<string>();
	files.forEach((file, index) => {
		if (options.acceptsPaths && options.resolvePath) {
			try {
				const original = options.resolvePath(file);
				if (original) {
					const path = options.isDirectory?.(index) ? directoryReferencePath(original) : original;
					quoteFilePath(path); // Same rooted-path validity rule as dropped files.
					paths.push(path);
					return;
				}
			} catch { /* No usable path: handled as a pathless file below. */ }
		}
		if (isInlineImageType(file.type)) {
			if (options.acceptsImages) images.push(file);
			else notices.add(PASTE_NOTICE.field);
		} else if (file.type.startsWith("image/")) {
			notices.add(PASTE_NOTICE.format);
		} else {
			notices.add(PASTE_NOTICE.noPath);
		}
	});
	return { paths, images, notices: [...notices] };
}
