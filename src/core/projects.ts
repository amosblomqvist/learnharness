/**
 * The project registry's pure logic (data/projects.json, contracts/projects.ts
 * ProjectsState): parsing, the implicit default project and id minting. The
 * file adapter is src/store/projects.ts; the service is src/server/projects.ts.
 *
 * The default project needs no record: a missing file, or a file that does
 * not list it, still yields it (named DEFAULT_PROJECT_NAME), always first.
 * Its record is written out the first time the registry is saved.
 */

import {
	DEFAULT_PROJECT_ID,
	DEFAULT_PROJECT_NAME,
	isProjectId,
	type ProjectInstructionsSnapshot,
	type ProjectRecord,
	type ProjectsState,
} from "./contracts/projects.ts";

/** The only registry version this build reads and writes. */
export const CURRENT_PROJECTS_VERSION = 1;

/** The default project predates the registry, so its implicit record carries
 *  no real creation time. */
const DEFAULT_PROJECT_TIME = new Date(0).toISOString();

export function defaultProjectRecord(): ProjectRecord {
	return { id: DEFAULT_PROJECT_ID, name: DEFAULT_PROJECT_NAME, instructions: "", createdAt: DEFAULT_PROJECT_TIME, updatedAt: DEFAULT_PROJECT_TIME };
}

/** The registry before anything was saved: the default project alone. */
export function emptyProjects(): ProjectsState {
	return { version: CURRENT_PROJECTS_VERSION, current: DEFAULT_PROJECT_ID, projects: [defaultProjectRecord()] };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Validate a registry read from disk (or about to be written). Throws on a
 *  newer version (the app is older than its data) and on anything malformed,
 *  so no write can replace what this build does not understand. Unknown
 *  fields are kept. The default project is added first when absent. */
export function parseProjects(raw: unknown): ProjectsState {
	if (!isObject(raw)) throw new Error("The projects file is not a JSON object.");
	const version = raw.version;
	if (typeof version === "number" && version > CURRENT_PROJECTS_VERSION) {
		throw new Error(
			`The projects file is stamped with version ${version}, but this build understands only ${CURRENT_PROJECTS_VERSION}. ` +
				"The app is older than its data — upgrade the app.",
		);
	}
	if (version !== CURRENT_PROJECTS_VERSION) throw new Error("The projects file has no valid version.");
	if (typeof raw.current !== "string") throw new Error("The projects file has no current project.");
	if (!Array.isArray(raw.projects)) throw new Error("The projects file has no project list.");
	const seen = new Set<string>();
	const projects: ProjectRecord[] = [];
	for (const entry of raw.projects) {
		if (
			!isObject(entry) ||
			!isProjectId(entry.id) ||
			typeof entry.name !== "string" ||
			typeof entry.instructions !== "string" ||
			typeof entry.createdAt !== "string" ||
			typeof entry.updatedAt !== "string"
		) {
			throw new Error("The projects file has an invalid project record.");
		}
		if (seen.has(entry.id)) throw new Error(`The projects file lists project ${entry.id} twice.`);
		seen.add(entry.id);
		projects.push({ ...entry } as unknown as ProjectRecord);
	}
	const defaultIndex = projects.findIndex((p) => p.id === DEFAULT_PROJECT_ID);
	if (defaultIndex === -1) projects.unshift(defaultProjectRecord());
	else if (defaultIndex > 0) projects.unshift(...projects.splice(defaultIndex, 1));
	return { ...raw, version: CURRENT_PROJECTS_VERSION, current: raw.current, projects };
}

/** The project the app shows: the registry's current one, or the default
 *  project when that names a project that no longer exists. */
export function currentProjectOf(state: ProjectsState): string {
	return state.projects.some((p) => p.id === state.current) ? state.current : DEFAULT_PROJECT_ID;
}

// ─── project instructions in a session ───────────────────────────────────────

/** The snapshot a new session freezes from its project (contracts/projects.ts
 *  ProjectInstructionsSnapshot); none when the project has no instructions. */
export function projectInstructionsSnapshot(project: Pick<ProjectRecord, "instructions">, now: string): ProjectInstructionsSnapshot | undefined {
	return project.instructions.trim() === "" ? undefined : { at: now, text: project.instructions };
}

/** The frozen instructions as the system prompt carries them, under a
 *  heading at the memory snapshot's level; none when the session has none. */
export function projectContextOf(record: { projectInstructions?: ProjectInstructionsSnapshot }): string | undefined {
	return record.projectInstructions ? `## Project instructions\n\n${record.projectInstructions.text}` : undefined;
}

/** The separator the agent puts between its composed prompt and the
 *  session context (agent/teacher-agent.ts), reused between the blocks. */
const SESSION_CONTEXT_SEPARATOR = "\n\n---\n\n";

/** The session context appended to the system prompt: the memory index,
 *  then the project instructions. A session without project instructions
 *  gets exactly its memory text (or nothing), byte for byte. */
export function composeSessionContext(memoryContext: string | undefined, projectContext: string | undefined): string | undefined {
	return [memoryContext, projectContext].filter(Boolean).join(SESSION_CONTEXT_SEPARATOR) || undefined;
}

/** A fresh id for a new project: "p-" and twelve hex digits from `random`
 *  (32 hex digits, e.g. a UUID without hyphens), never one in use. */
export function mintProjectId(state: ProjectsState, random: () => string): string {
	for (;;) {
		const id = `p-${random().replace(/[^0-9a-f]/g, "").slice(0, 12)}`;
		if (isProjectId(id) && id.length === 14 && !state.projects.some((p) => p.id === id)) return id;
	}
}
