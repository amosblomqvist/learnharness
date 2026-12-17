import type { ImageContent } from "@earendil-works/pi-ai";

const RASTER_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp"]);

/** Only native raster blocks with standard base64 data can become image sources. */
export function toolResultImages(content: unknown): ImageContent[] {
	if (!Array.isArray(content)) return [];
	return content.filter((block): block is ImageContent => {
		if (block === null || typeof block !== "object") return false;
		const { type, data, mimeType } = block as Partial<ImageContent>;
		return type === "image" && typeof mimeType === "string" && RASTER_MIME_TYPES.has(mimeType)
			&& typeof data === "string" && data.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}(?![\s\S])/.test(data);
	});
}
