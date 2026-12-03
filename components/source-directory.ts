"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { OrganizationAction, SourceDirectory } from "@/src/core";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { useProject } from "@/components/project-context";
import { projectBody, projectFetch } from "@/components/project-fetch";

/**
 * The shared source organization (folders + placements), read and changed
 * through the existing /api/graph/sources route. The session sidebar and the
 * graph's folder filter use this; Chains keeps its own established reader
 * over the same route. Operation-based writes only — never whole-state.
 *
 * The organization is the CURRENT project's: every read and write names it,
 * and switching project drops the old project's directory at once.
 *
 * A failed read leaves `directory` undefined: callers fall back to their
 * folder-less presentation instead of failing.
 */
export function useSourceDirectory(enabled: boolean) {
	const { current: projectId } = useProject();
	// Tagged with its project: the old project's folders never show under the new one.
	const [held, setHeld] = useState<{ projectId: string; directory: SourceDirectory }>();
	const directory = held?.projectId === projectId ? held.directory : undefined;
	const [failure, setFailure] = useState("");
	const version = useRef(0);
	const request = useRef<AbortController | null>(null);
	const tail = useRef<Promise<unknown>>(Promise.resolve());

	const read = useCallback(async () => {
		const current = ++version.current;
		request.current?.abort();
		const controller = new AbortController();
		request.current = controller;
		try {
			const response = await projectFetch(projectId, "/api/graph/sources", { cache: "no-store", signal: controller.signal });
			if (!response.ok) throw new Error("Could not read folders.");
			const body = await response.json() as SourceDirectory;
			if (!controller.signal.aborted && current === version.current) setHeld({ projectId, directory: body });
		} catch {
			// Keep the last good organization; a transient failure must not
			// collapse the list into a different shape.
		}
	}, [projectId]);

	useEffect(() => {
		if (!enabled) return;
		void read();
		return () => { version.current++; request.current?.abort(); request.current = null; };
	}, [enabled, read]);
	useServerEvent("sources-changed", () => { if (enabled) void read(); });
	useServerEvent("chats-changed", () => { if (enabled) void read(); });
	useServerResync(() => { if (enabled) void read(); });

	const change = useCallback((action: OrganizationAction): Promise<string | undefined> => {
		const operation = tail.current.catch(() => {}).then(async () => {
			try {
				const response = await fetch("/api/graph/sources", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(projectBody(action, projectId)),
				});
				const body = await response.json() as { createdFolderId?: unknown; error?: unknown };
				if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : "Could not save folders.");
				// The acknowledgement describes the directory at commit time; a
				// later window's write may already be reflected in an SSE read.
				// Never install the POST snapshot. Reconcile with a fresh GET.
				await read();
				setFailure("");
				return typeof body.createdFolderId === "string" ? body.createdFolderId : undefined;
			} catch (error) {
				setFailure(error instanceof Error ? error.message : String(error));
				throw error;
			}
		});
		tail.current = operation;
		return operation;
	}, [read, projectId]);

	return { directory, failure, clearFailure: () => setFailure(""), reportFailure: setFailure, change };
}
