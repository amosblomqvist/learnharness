// Shared SVG → desktop icon rendering (resvg). Used by scripts/make-icons.mjs
// (the committed LearnHarness icon set) and scripts/brand/generate.mjs (the
// per-college icon set under build/brand/). Each size renders DIRECTLY from
// the SVG — sharper edges than downsampling one raster.
import { Resvg } from "@resvg/resvg-js";

/** Render `svg` to a square PNG of `size` px. */
export function renderPng(svg, size) {
	return new Resvg(svg, { fitTo: { mode: "width", value: size } }).render(size, size).asPng();
}

/** The Windows icon sizes (.ico PNG entries). */
export const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

/** A Windows .ico: ICONDIR header + one PNG entry per ICO_SIZES size. */
export function renderIco(svg) {
	const pngs = ICO_SIZES.map((size) => renderPng(svg, size));
	// Header (6) + one 16-byte directory entry per image, then the PNGs.
	const header = Buffer.alloc(6 + ICO_SIZES.length * 16);
	header.writeUInt16LE(0, 0); // reserved
	header.writeUInt16LE(1, 2); // type: icon
	header.writeUInt16LE(ICO_SIZES.length, 4);
	let offset = header.length;
	ICO_SIZES.forEach((size, i) => {
		const e = 6 + i * 16;
		header.writeUInt8(size === 256 ? 0 : size, e); // 0 encodes 256
		header.writeUInt8(size === 256 ? 0 : size, e + 1);
		header.writeUInt8(0, e + 2); // colors
		header.writeUInt8(0, e + 3); // reserved
		header.writeUInt16LE(1, e + 4); // planes
		header.writeUInt16LE(32, e + 6); // bpp
		header.writeUInt32LE(pngs[i].length, e + 8);
		header.writeUInt32LE(offset, e + 12);
		offset += pngs[i].length;
	});
	return Buffer.concat([header, ...pngs]);
}
