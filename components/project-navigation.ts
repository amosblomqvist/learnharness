/**
 * Which project the window shows, and when that changes by itself.
 *
 * - Opening a session of another project makes that project current: every
 *   way in (a link, back/forward, the activity dock, a memory entry, a
 *   citation, a plugin) ends on /chat/<id>, so the session page decides.
 * - Switching project by hand while a session of the old project is open
 *   goes to the new project's home: the session does not belong there.
 */

/** The session id a /chat/<id> path opens; null for any other path and for
 *  the draft view (/chat/new). */
export function chatIdOfPath(pathname: string): string | null {
	const match = /^\/chat\/([^/]+)\/?$/.exec(pathname);
	if (!match || match[1] === "new") return null;
	try { return decodeURIComponent(match[1]!); } catch { return match[1]!; }
}

/** The project to switch to when a session page opens: the session's own,
 *  unless it already is the current one. */
export function projectToAdopt(sessionProjectId: string, currentProjectId: string): string | null {
	return sessionProjectId === currentProjectId ? null : sessionProjectId;
}

/** Where a manual project switch lands: home when a session is open (it
 *  belongs to the old project), nowhere otherwise. */
export function pathAfterSwitch(pathname: string): string | null {
	return chatIdOfPath(pathname) === null ? null : "/";
}

/** A turn started in a session the list does not show. A brand-new session
 *  earns one refetch; one the refetch still does not show belongs to
 *  another project (or is gone), so asking again on every start would
 *  refetch forever. `asked` is the caller's memory of ids already asked
 *  about; it is updated here. */
export function turnStartNeedsRefresh(id: string, listed: readonly { id: string }[] | null, asked: Set<string>): boolean {
	if (listed?.some((c) => c.id === id)) return false;
	if (asked.has(id)) return false;
	asked.add(id);
	return true;
}
