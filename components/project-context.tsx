"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DEFAULT_PROJECT_ID, DEFAULT_PROJECT_NAME } from "@/src/core";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { projectToAdopt } from "@/components/project-navigation";

/** One project as the client sees it (GET /api/projects). */
export interface ProjectSummary {
	id: string;
	name: string;
	instructions: string;
	sessionCount: number;
}

export interface ProjectsSnapshot {
	current: string;
	projects: ProjectSummary[];
}

export interface ProjectContextValue extends ProjectsSnapshot {
	/** The current project's record (the default one when the id is unknown). */
	currentProject: ProjectSummary;
	/** Make a project current — the server remembers it for every window and
	 *  the next launch. Optimistic: the window switches at once. */
	switchProject: (id: string) => Promise<void>;
	/** Re-read the registry (after a create, rename or delete). */
	refresh: () => Promise<void>;
}

const DEFAULT_SNAPSHOT: ProjectsSnapshot = {
	current: DEFAULT_PROJECT_ID,
	projects: [{ id: DEFAULT_PROJECT_ID, name: DEFAULT_PROJECT_NAME, instructions: "", sessionCount: 0 }],
};

/** Pure: the snapshot a GET /api/projects body means, or null when it is not one. */
export function parseProjectsSnapshot(body: unknown): ProjectsSnapshot | null {
	if (typeof body !== "object" || body === null) return null;
	const { current, projects } = body as { current?: unknown; projects?: unknown };
	if (typeof current !== "string" || !Array.isArray(projects)) return null;
	const list: ProjectSummary[] = [];
	for (const raw of projects) {
		if (typeof raw !== "object" || raw === null) return null;
		const p = raw as Record<string, unknown>;
		if (typeof p.id !== "string" || typeof p.name !== "string") return null;
		list.push({
			id: p.id,
			name: p.name,
			instructions: typeof p.instructions === "string" ? p.instructions : "",
			sessionCount: typeof p.sessionCount === "number" ? p.sessionCount : 0,
		});
	}
	if (list.length === 0) return null;
	return { current: list.some((p) => p.id === current) ? current : list[0]!.id, projects: list };
}

/** Pure: the context value over a snapshot. */
export function projectContextValue(
	snapshot: ProjectsSnapshot,
	actions: Pick<ProjectContextValue, "switchProject" | "refresh">,
): ProjectContextValue {
	const currentProject = snapshot.projects.find((p) => p.id === snapshot.current) ?? snapshot.projects[0]!;
	return { ...snapshot, currentProject, ...actions };
}

// Without a provider (isolated renders, tests) the default project is the
// only one and switching does nothing.
const ProjectContext = createContext<ProjectContextValue>(
	projectContextValue(DEFAULT_SNAPSHOT, { switchProject: async () => {}, refresh: async () => {} }),
);

export function useProject(): ProjectContextValue {
	return useContext(ProjectContext);
}

/**
 * Seeded server-side (the layout reads the registry), so the first frame
 * shows the right project. Switching PUTs the current project to the server
 * and every window follows through `projects-changed`.
 */
export function ProjectProvider({ initial, children }: { initial: ProjectsSnapshot; children: ReactNode }) {
	const [snapshot, setSnapshot] = useState<ProjectsSnapshot>(initial);
	// The project a switch is still saving: a registry read that lands first
	// must not flip the window back to the old project.
	const switching = useRef<string | null>(null);

	const refresh = useCallback(async () => {
		try {
			const res = await fetch("/api/projects", { cache: "no-store" });
			if (!res.ok) return;
			const next = parseProjectsSnapshot(await res.json());
			if (!next) return;
			const pending = switching.current;
			setSnapshot(pending && next.projects.some((p) => p.id === pending) ? { ...next, current: pending } : next);
		} catch {
			// a transient failure keeps the last registry
		}
	}, []);

	const switchProject = useCallback(async (id: string) => {
		switching.current = id;
		setSnapshot((s) => (s.current === id || !s.projects.some((p) => p.id === id) ? s : { ...s, current: id }));
		try {
			await fetch("/api/projects/current", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ projectId: id }),
			});
		} catch {
			// the registry read below puts the window back on the server's truth
		} finally {
			if (switching.current === id) switching.current = null;
		}
		await refresh();
	}, [refresh]);

	useServerEvent("projects-changed", () => void refresh());
	useServerResync(() => void refresh());

	const value = useMemo(() => projectContextValue(snapshot, { switchProject, refresh }), [snapshot, switchProject, refresh]);
	return <ProjectContext.Provider value={value}>{children}</ProjectContext.Provider>;
}

/**
 * Rendered by a session page: opening a session of another project makes
 * that project current (link, back/forward, dock, memory, citation, plugin).
 * Keyed on the session, not on the current project, so a manual switch away
 * from an open session is not undone by the page that is about to leave.
 */
export function AdoptSessionProject({ chatId, projectId }: { chatId: string; projectId: string }) {
	const { current, switchProject } = useProject();
	const currentRef = useRef(current);
	currentRef.current = current;
	useEffect(() => {
		const target = projectToAdopt(projectId, currentRef.current);
		if (target !== null) void switchProject(target);
	}, [chatId, projectId]);
	return null;
}
