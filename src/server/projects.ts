/**
 * Projects (contracts/projects.ts): the registry service behind
 * /api/projects, and the one place routes resolve which project a request
 * means. A project owns its sessions (ChatRecord.projectId), its graph
 * (graphStoreFor) and free-text instructions frozen onto each new session.
 *
 * Requests name their project explicitly; one that names none (a plugin, a
 * script, a smoke test) gets the current project — the one the app last
 * showed, kept in the registry and shared by every window. Inside a session
 * nothing reads the current project: the session's own record decides.
 */

import { randomUUID } from "node:crypto";
import { DEFAULT_PROJECT_ID, isProjectId, projectIdOf, type ProjectInstructionsSnapshot, type ProjectRecord } from "../core/contracts/projects.ts";
import { currentProjectOf, mintProjectId, projectInstructionsSnapshot } from "../core/projects.ts";
import { projectExtractionBusy } from "../agent/subagents/extraction.ts";
import { removeProjectDirectory } from "../store/project-dirs.ts";
import { graphStoreFor, stores } from "./stores.ts";
import { memoryManager, projectMemoryTopicCount, removeProjectMemory } from "./memory.ts";

/** A refused project request — the route maps it straight to HTTP. */
export class ProjectError extends Error {
	constructor(message: string, public readonly status: 400 | 404 | 409, public readonly code: string) {
		super(message);
		this.name = "ProjectError";
	}
}

/** The project the app currently shows (the default project when the
 *  registry names one that no longer exists). */
export function currentProjectId(): string {
	return currentProjectOf(stores.projectStore.read());
}

/** Whether `id` names a project in the registry (the default always does). */
export function projectExists(id: unknown): id is string {
	return isProjectId(id) && stores.projectStore.read().projects.some((p) => p.id === id);
}

export function getProject(id: string): ProjectRecord | null {
	return stores.projectStore.read().projects.find((p) => p.id === id) ?? null;
}

/** The instructions a session created in the project now freezes; none
 *  when the project has none. */
export function projectInstructionsFor(projectId: string, now: string): ProjectInstructionsSnapshot | undefined {
	const project = getProject(projectId);
	return project ? projectInstructionsSnapshot(project, now) : undefined;
}

export type ProjectResolution = { ok: true; projectId: string } | { ok: false; status: 404; error: string };

/** The project a request names: absent (undefined or null) means the
 *  current project; anything else must be a known project id, or 404. */
export function resolveProjectId(raw: unknown): ProjectResolution {
	if (raw === undefined || raw === null) return { ok: true, projectId: currentProjectId() };
	if (!projectExists(raw)) return { ok: false, status: 404, error: "No such project" };
	return { ok: true, projectId: raw };
}

/** resolveProjectId over the request's ?projectId= query parameter (GET
 *  and DELETE routes). */
export function projectFromQuery(request: Request): ProjectResolution {
	return resolveProjectId(new URL(request.url).searchParams.get("projectId"));
}

/** The number of sessions in each project (every kind). */
function sessionCounts(): Map<string, number> {
	const counts = new Map<string, number>();
	for (const chat of stores.chatStore.listChats()) counts.set(chat.projectId, (counts.get(chat.projectId) ?? 0) + 1);
	return counts;
}

export interface ProjectListItem extends ProjectRecord {
	sessionCount: number;
}

/** GET /api/projects: every project (the default first, then in creation
 *  order) with its session count, and the current project. */
export function listProjects(): { current: string; projects: ProjectListItem[] } {
	const state = stores.projectStore.read();
	const counts = sessionCounts();
	return {
		current: currentProjectOf(state),
		projects: state.projects.map((p) => ({ ...p, sessionCount: counts.get(p.id) ?? 0 })),
	};
}

function bodyObject(raw: unknown): Record<string, unknown> {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new ProjectError("Body must be a JSON object", 400, "bad_request");
	return raw as Record<string, unknown>;
}

function parseName(value: unknown): string {
	if (typeof value !== "string" || value.trim() === "") throw new ProjectError("name must be a non-empty string", 400, "bad_name");
	return value.trim();
}

function parseInstructions(value: unknown): string {
	if (typeof value !== "string") throw new ProjectError("instructions must be a string", 400, "bad_instructions");
	return value;
}

/** POST /api/projects {name, instructions?}: a new project, not made current. */
export function createProject(raw: unknown): ProjectRecord {
	const body = bodyObject(raw);
	const name = parseName(body.name);
	const instructions = body.instructions === undefined ? "" : parseInstructions(body.instructions);
	const state = stores.projectStore.read();
	const now = new Date().toISOString();
	const project: ProjectRecord = { id: mintProjectId(state, () => randomUUID()), name, instructions, createdAt: now, updatedAt: now };
	stores.projectStore.write({ ...state, projects: [...state.projects, project] });
	return project;
}

/** PATCH /api/projects/:id {name?, instructions?}. Changed instructions
 *  reach only sessions created afterwards; existing sessions keep their
 *  snapshot. The default project can be renamed like any other. */
export function updateProject(id: string, raw: unknown): ProjectRecord {
	const body = bodyObject(raw);
	if (body.name === undefined && body.instructions === undefined) throw new ProjectError("Body must set name or instructions", 400, "bad_request");
	const name = body.name === undefined ? undefined : parseName(body.name);
	const instructions = body.instructions === undefined ? undefined : parseInstructions(body.instructions);
	const state = stores.projectStore.read();
	const existing = state.projects.find((p) => p.id === id);
	if (!existing) throw new ProjectError("No such project", 404, "not_found");
	const project: ProjectRecord = {
		...existing,
		...(name !== undefined ? { name } : {}),
		...(instructions !== undefined ? { instructions } : {}),
		updatedAt: new Date().toISOString(),
	};
	stores.projectStore.write({ ...state, projects: state.projects.map((p) => (p.id === id ? project : p)) });
	return project;
}

/** PUT /api/projects/current {projectId}: the project the app shows next,
 *  in every window and after a restart. */
export function setCurrentProject(raw: unknown): string {
	const body = bodyObject(raw);
	const projectId = body.projectId;
	if (!projectExists(projectId)) throw new ProjectError("No such project", 404, "not_found");
	const state = stores.projectStore.read();
	if (state.current !== projectId) stores.projectStore.write({ ...state, current: projectId });
	return projectId;
}

/** What deleting a project would remove (the confirmation dialog), and
 *  whether it is allowed at all: only a project without sessions. */
export interface ProjectDeletionPreview {
	project: ProjectRecord;
	sessionCount: number;
	importedNotes: number;
	memoryTopics: number;
}

export function projectDeletionPreview(id: string): ProjectDeletionPreview {
	const project = getProject(id);
	if (!project) throw new ProjectError("No such project", 404, "not_found");
	return {
		project,
		sessionCount: sessionCounts().get(id) ?? 0,
		importedNotes: graphStoreFor(id).readSources().length,
		memoryTopics: projectMemoryTopicCount(id),
	};
}

/**
 * DELETE /api/projects/:id — only an empty project: never the default one
 * (400), never one that still has sessions (409: move or delete them
 * first), never while an import or extraction runs in it (409). Then, in
 * one synchronous stretch: its memory topics, its graph directory (imported
 * notes and all, file by file) and last its registry entry, so a failure
 * part-way leaves a project that can be deleted again. The current project
 * falls back to the default one when it was this project.
 */
export function deleteProject(id: string): { importedNotes: number; memoryTopics: number } {
	if (id === DEFAULT_PROJECT_ID) throw new ProjectError("The default project cannot be deleted", 400, "default_project");
	const state = stores.projectStore.read();
	if (!state.projects.some((p) => p.id === id)) throw new ProjectError("No such project", 404, "not_found");
	const sessions = stores.chatStore.listChats().filter((chat) => projectIdOf(chat) === id).length;
	if (sessions > 0) {
		throw new ProjectError(
			`This project still has ${sessions} session${sessions === 1 ? "" : "s"}. Move them to another project or delete them first.`,
			409,
			"project_has_sessions",
		);
	}
	if (projectExtractionBusy(id)) {
		throw new ProjectError("An import or extraction is running in this project — try again when it finishes", 409, "extraction_running");
	}
	// The memory manager may be writing topics into this project; removing
	// them under it would leave topics that belong to no project.
	if (memoryManager.busy()) {
		throw new ProjectError("The memory manager is running — try again when it finishes", 409, "memory_manager_running");
	}
	// THE SYNC BLOCK — no awaits below: nothing can start in this project
	// between the gates and the removal.
	const importedNotes = graphStoreFor(id).readSources().length;
	const memoryTopics = removeProjectMemory(id);
	removeProjectDirectory(id);
	const projects = state.projects.filter((p) => p.id !== id);
	stores.projectStore.write({ ...state, projects, current: state.current === id ? DEFAULT_PROJECT_ID : state.current });
	return { importedNotes, memoryTopics };
}
