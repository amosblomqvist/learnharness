import { COMMUNITY_README_IMAGE_LIMIT } from "../core/community-catalog.ts";

const MAX_DIMENSION = 4096, MAX_PIXELS = 8_000_000;
function dimensionsAllowed(width: number, height: number) {
	return width > 0 && height > 0 && width <= MAX_DIMENSION && height <= MAX_DIMENSION && width * height <= MAX_PIXELS;
}
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
function pngDimensionsAllowed(bytes: Buffer) {
	if (bytes.length < 33 || !bytes.subarray(0, 8).equals(pngSignature) || bytes.readUInt32BE(8) !== 13 || bytes.toString("ascii", 12, 16) !== "IHDR" || !dimensionsAllowed(bytes.readUInt32BE(16), bytes.readUInt32BE(20))) return false;
	// Only static raster screenshots. Bounds-check the chunk layout and refuse
	// animated PNG, which can consume many decoded frames despite a small file.
	for (let offset = 8; offset + 12 <= bytes.length;) {
		const size = bytes.readUInt32BE(offset), type = bytes.toString("ascii", offset + 4, offset + 8);
		const next = offset + size + 12;
		if (next > bytes.length || type === "acTL") return false;
		if (type === "IEND") return size === 0 && next === bytes.length;
		offset = next;
	}
	return false;
}
function jpegDimensionsAllowed(bytes: Buffer) {
	if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
	for (let offset = 2; offset < bytes.length;) {
		if (bytes[offset++] !== 0xff) return false;
		while (bytes[offset] === 0xff) offset++;
		const marker = bytes[offset++];
		if (marker === undefined || marker === 0xd9 || marker === 0xda || marker === 0x00 || offset + 2 > bytes.length) return false;
		const size = bytes.readUInt16BE(offset);
		if (size < 2 || offset + size > bytes.length) return false;
		// Start-of-frame markers contain the dimensions before entropy data.
		if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
			return size >= 8 && dimensionsAllowed(bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3));
		}
		offset += size;
	}
	return false;
}

/** The route returns only a bounded raster image with a fixed MIME type. This
 * is not an image decoder: the browser handles pixel decoding, and invalid or
 * unsupported files fail closed instead of being served as active content. */
export function communityReadmeImageMime(path: string, bytes: Buffer): "image/png" | "image/jpeg" | undefined {
	if (bytes.length > COMMUNITY_README_IMAGE_LIMIT) return;
	if (/\.png$/i.test(path) && pngDimensionsAllowed(bytes)) return "image/png";
	if (/\.jpe?g$/i.test(path) && jpegDimensionsAllowed(bytes)) return "image/jpeg";
}
