/**
 * Regenerate title (the sidebar session menu): ask the server to name the
 * session again. On success the new title goes out as the same window event
 * a rename uses (lh:chat-renamed), so every open view updates at once; on
 * failure the server's message comes back for the sidebar's error bar.
 * Plain function with injectable seams, like the other client helpers.
 */
export async function regenerateTitle(
	id: string,
	deps: { fetch?: typeof fetch; dispatch?: (event: Event) => void } = {},
): Promise<{ ok: true; title: string } | { ok: false; error: string }> {
	const doFetch = deps.fetch ?? fetch;
	const dispatch = deps.dispatch ?? ((event: Event) => window.dispatchEvent(event));
	let res: Response;
	try {
		res = await doFetch(`/api/chats/${encodeURIComponent(id)}/title`, { method: "POST" });
	} catch {
		return { ok: false, error: "Could not reach the app to regenerate the title." };
	}
	const body = (await res.json().catch(() => null)) as { title?: unknown; error?: unknown } | null;
	if (res.ok && typeof body?.title === "string") {
		dispatch(new CustomEvent("lh:chat-renamed", { detail: { id, title: body.title } }));
		return { ok: true, title: body.title };
	}
	return { ok: false, error: typeof body?.error === "string" && body.error ? body.error : `Could not regenerate the title (${res.status}).` };
}

/** Whether a rename editor's commit is no rename: empty, or equal to a title
 *  the learner already saw (the one it opened with, or the current one). A
 *  generated title can land while the editor is open, so an untouched commit
 *  must neither revert it nor mark the session renamed by hand. */
export function isUntouchedRename(next: string, openedWith: string, current: string = openedWith): boolean {
	const t = next.trim();
	return t === "" || t === current || t === openedWith;
}
