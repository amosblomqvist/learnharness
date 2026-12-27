/** Advisory icon metadata. The host resolves these names against its own Lucide pack. */
export function normalizePluginIcon(value: unknown): string | undefined {
	return typeof value === "string" && value.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*(?![\s\S])/.test(value) ? value : undefined;
}
