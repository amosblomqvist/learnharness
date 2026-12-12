/** Output is always bounded, including a single unusually large stored field. */
export function imageFree(value: unknown): unknown {
	if (typeof value === "string") return value.replace(/data:image\/[^;\s]+;base64,[A-Za-z0-9+/=\s]+/g, "[image]");
	if (Array.isArray(value)) return value.map(imageFree);
	if (value && typeof value === "object") {
		const record = value as Record<string, unknown>;
		if (record.type === "image" || (typeof record.mimeType === "string" && record.mimeType.startsWith("image/"))) {
			return "[image]";
		}
		return Object.fromEntries(
			Object.entries(record).map(([key, entry]) => [
				key,
				key === "imageSnapshots" || key === "images" ? "[image]" : imageFree(entry),
			]),
		);
	}
	return value;
}

export function page(value: unknown, format: "json" | "markdown" | "text", cursor = "0", pageSize = 12000) {
	if (!/^\d+$/.test(cursor)) throw new Error("Invalid cursor");
	const offset = Number(cursor);
	const clean = imageFree(value);
	const text = format === "json" ? JSON.stringify(clean, null, 2) : String(clean);
	if (!Number.isSafeInteger(offset) || offset > text.length) throw new Error("Cursor out of range");
	const end = Math.min(text.length, offset + pageSize);
	return {
		format,
		text: text.slice(offset, end),
		nextCursor: end < text.length ? String(end) : null,
		totalChars: text.length,
	};
}
