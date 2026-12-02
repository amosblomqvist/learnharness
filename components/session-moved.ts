/**
 * "A session changed project", for the views that did not do the move: the
 * top bar's project chip moves the open session, the sidebar patches its list
 * and follows the session; the sidebar's own moves update the chip.
 */

export const SESSION_MOVED_EVENT = "lh:session-moved";

export interface SessionMovedDetail {
	id: string;
	projectId: string;
	graphRevision: number;
	/** Who moved it: the announcer's own listener ignores the echo. */
	source: "sidebar" | "top-bar";
}

export function announceSessionMoved(detail: SessionMovedDetail): void {
	window.dispatchEvent(new CustomEvent<SessionMovedDetail>(SESSION_MOVED_EVENT, { detail }));
}
