/**
 * Projects: a project groups sessions, owns
 * its own knowledge graph and its own memory topics (the Profile stays
 * global), and carries free-text instructions that are frozen onto each new
 * session. Every record without a project field belongs to the default
 * project, so data written before projects existed needs no migration.
 */

/** The default project's fixed id. It always exists, cannot be deleted, and
 * keeps the pre-project storage locations (data/graph). */
export const DEFAULT_PROJECT_ID = "default";

/** The default project's name until the learner renames it. */
export const DEFAULT_PROJECT_NAME = "Default";

/** One project in the registry (data/projects.json). */
export interface ProjectRecord {
	id: string;
	name: string;
	/** Free-text instructions appended to the system prompt of sessions
	 * created in this project; empty when none. */
	instructions: string;
	createdAt: string;
	updatedAt: string;
}

/** The project registry file. `current` is the project the app last showed,
 * shared by every window and restored on the next launch. */
export interface ProjectsState {
	version: 1;
	current: string;
	projects: ProjectRecord[];
}

/** A project's instructions as frozen onto a session at creation (like
 * MemorySnapshot): unchanged for the session's life so the system prompt
 * stays byte-stable; re-stamped only when the session moves project. */
export interface ProjectInstructionsSnapshot {
	/** When the snapshot was taken (ISO). */
	at: string;
	/** The text appended to the session's system prompt. */
	text: string;
}

/** Project ids name a directory (data/projects/<id>/), so only lowercase
 * letters, digits and inner hyphens are allowed. */
const PROJECT_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

export function isProjectId(value: unknown): value is string {
	return typeof value === "string" && PROJECT_ID_PATTERN.test(value);
}

/** The project a record belongs to; absent means the default project. */
export function projectIdOf(record: { projectId?: string } | null | undefined): string {
	return record?.projectId ?? DEFAULT_PROJECT_ID;
}
