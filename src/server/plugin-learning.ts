import type { PluginGraphFileData, PluginLearningData } from "../core/plugins.ts";
import type { ChatStore, GraphStore } from "../core/ports.ts";
import { graphSnapshot } from "../core/graph.ts";
import { isProjectId } from "../core/contracts/projects.ts";

export interface PluginLearningDeps {
	directory: string;
	chatStore: ChatStore;
	/** One project's graph store, resolved per call (the project can change).
	 * Undefined means the current project; an unknown project throws. */
	graphStore: (projectId?: string) => GraphStore;
	/** The project the app currently shows. */
	currentProjectId(): string;
	isBusy(id: string): boolean;
	isCompacting(id: string): boolean;
	readMetadata(name: "render-settings.json" | "format.json", projectId?: string): unknown;
}

/** A plugin names a project by id, or omits it for the current one. */
function projectArgument(projectId: unknown): string | undefined {
	if (projectId === undefined) return undefined;
	if (!isProjectId(projectId)) throw new Error("Invalid project id");
	return projectId;
}

/** A deliberately thin, read-only facade. Every read is fresh; this is not a
 * transaction spanning several files. Native transcript content is preserved.
 * Raw ledgers use the same version guards and validation as the core store. */
export function createPluginLearningData(deps: PluginLearningDeps): PluginLearningData {
	const readers: { [K in keyof PluginGraphFileData]: (projectId?: string) => PluginGraphFileData[K] } = {
		"nodes.jsonl": (project) => deps.graphStore(project).readNodes(),
		"chains.jsonl": (project) => deps.graphStore(project).readChains(),
		"sessions.jsonl": (project) => deps.graphStore(project).readCheckpoints(),
		"coverage.jsonl": (project) => deps.graphStore(project).readCoverage(),
		"sources.json": (project) => deps.graphStore(project).readSources(),
		"positions.json": (project) => deps.graphStore(project).readPositions(),
		"render-settings.json": (project) => deps.readMetadata("render-settings.json", project),
		"format.json": (project) => deps.readMetadata("format.json", project),
	};
	return {
		directory: deps.directory,
		currentProjectId: () => deps.currentProjectId(),
		listSessions: () => deps.chatStore.listChats().map((s) => ({ ...s, busy: deps.isBusy(s.id), compacting: deps.isCompacting(s.id) })),
		getSession: (id) => {
			if (typeof id !== "string" || !/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("Invalid learning session id");
			return deps.chatStore.getChat(id);
		},
		graph: (projectId) => graphSnapshot({ chatStore: deps.chatStore, graphStore: deps.graphStore(projectArgument(projectId)) }),
		readGraphFile: (name, projectId) => {
			if (!Object.hasOwn(readers, name)) throw new Error("Unknown learning-data file");
			return readers[name](projectArgument(projectId));
		},
	};
}
