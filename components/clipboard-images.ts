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
