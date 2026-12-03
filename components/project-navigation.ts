/**
 * Which project the window shows, and when that changes by itself.
 *
 * - Opening a session of another project makes that project current: every
 *   way in (a link, back/forward, the activity dock, a memory entry, a
 *   citation, a plugin) ends on /chat/<id>, so the session page decides.
 * - Switching project by hand while a session of the old project is open
 *   goes to the new project's home: the session does not belong there.
 * - Moving the open session to another project makes that project current;
 *   the session stays open.
 * - Creating a project switches to it and goes to its home.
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

/** The project to switch to after a session was moved: when the moved session is
 *  the one that is open it goes with it, so the target project becomes current
 *  and the session stays open (any other session moves without a switch). */
export function projectAfterMove(pathname: string, movedChatId: string, targetProjectId: string, currentProjectId: string): string | null {
	if (chatIdOfPath(pathname) !== movedChatId) return null;
	return targetProjectId === currentProjectId ? null : targetProjectId;
}

/** Where a newly created project lands: its own home. */
export const NEW_PROJECT_PATH = "/";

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
