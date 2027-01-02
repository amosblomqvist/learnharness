"use client";

/**
 * The workspaces client context (workspaces wave, Phase 3A): loads the
 * registry from GET /api/workspaces, reconciles the browser-storage active
 * id with the server truth on boot, and follows server-side switches over
 * the SSE channel — another tab (or Electron) switching means THIS tab
 * reloads to "/" instead of ever writing into the wrong workspace.
 *
 * The manager modal renders inside the provider, so any surface (sidebar
 * footer, collapsed rail button, Mod+Shift+W) opens it through the context.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ArchivedWorkspaceRecord, CreateWorkspaceMode, WorkspaceAuthMode, WorkspaceSummary } from "@/src/core";
import { useServerEvent } from "@/components/server-events";
import { WorkspaceManagerModal } from "@/components/workspace-switcher";
import { getActiveClientWorkspaceId, setActiveClientWorkspaceId } from "@/components/workspace-storage";

export type WorkspaceManagerTab = "workspaces" | "create" | "manage" | "archived";

export interface CreateWorkspaceInput {
	name: string;
	mode: CreateWorkspaceMode;
	sourceId?: string;
	authMode?: WorkspaceAuthMode;
	/** Switch to the new workspace right after creating it. */
	switchTo?: boolean;
	switchAfterCreate?: boolean;
}

export interface UpdateWorkspaceInput {
	name?: string;
	authMode?: WorkspaceAuthMode;
}

export type SwitchWorkspaceResult =
	| { ok: true }
	| { ok: false; error: string; busyReasons: string[] };

export type WorkspaceResult<T = WorkspaceSummary> =
	| { ok: true; workspace: T }
	| { ok: false; error: string; busyReasons: string[] };

export type CreateWorkspaceResult =
	| { ok: true; workspace: WorkspaceSummary; switchResult?: SwitchWorkspaceResult }
	| { ok: false; error: string; busyReasons: string[] };

export type ArchiveWorkspaceResult =
	| { ok: true; archived: ArchivedWorkspaceRecord }
	| { ok: false; error: string; busyReasons: string[] };

export type PermanentlyDeleteWorkspaceResult =
	| { ok: true; archiveId: string }
	| { ok: false; error: string; busyReasons: string[] };

export interface WorkspacesContextValue {
	activeId: string;
	epoch: number;
	workspaces: WorkspaceSummary[];
	archived: ArchivedWorkspaceRecord[];
	loading: boolean;
	error: string | null;
	/** Why the last switch/update was refused as busy (409), for banners. */
	busyReasons: string[];
	modalOpen: boolean;
	modalTab: WorkspaceManagerTab;
	openModal: (initialTab?: WorkspaceManagerTab) => void;
	closeModal: () => void;
	switchWorkspace: (id: string) => Promise<SwitchWorkspaceResult>;
	createWorkspace: (input: CreateWorkspaceInput, options?: { switchTo?: boolean }) => Promise<CreateWorkspaceResult>;
	updateWorkspace: (id: string, input: UpdateWorkspaceInput) => Promise<WorkspaceResult>;
	archiveWorkspace: (id: string) => Promise<ArchiveWorkspaceResult>;
	restoreWorkspace: (archiveId: string) => Promise<WorkspaceResult>;
	permanentlyDeleteWorkspace: (archiveId: string) => Promise<PermanentlyDeleteWorkspaceResult>;
	refresh: () => Promise<void>;
}

const WorkspacesContext = createContext<WorkspacesContextValue | null>(null);

export function useWorkspaces(): WorkspacesContextValue {
	const ctx = useContext(WorkspacesContext);
	if (!ctx) throw new Error("useWorkspaces requires <WorkspaceProvider>");
	return ctx;
}

/** For surfaces that may mount outside the provider (unit fixtures, the
 *  keyboard dispatcher): null instead of a throw. */
export function useOptionalWorkspaces(): WorkspacesContextValue | null {
	return useContext(WorkspacesContext);
}

interface WorkspacesListData {
	activeId: string;
	epoch: number;
	workspaces: WorkspaceSummary[];
	archived: ArchivedWorkspaceRecord[];
}

function asListData(data: unknown): WorkspacesListData | null {
	if (!data || typeof data !== "object") return null;
	const d = data as Record<string, unknown>;
	if (typeof d["activeId"] !== "string") return null;
	return {
		activeId: d["activeId"],
		epoch: typeof d["epoch"] === "number" ? d["epoch"] : 0,
		workspaces: Array.isArray(d["workspaces"]) ? (d["workspaces"] as WorkspaceSummary[]) : [],
		archived: Array.isArray(d["archived"]) ? (d["archived"] as ArchivedWorkspaceRecord[]) : [],
	};
}

function errorMessage(data: unknown, fallback: string): string {
	if (data && typeof data === "object" && typeof (data as { error?: unknown }).error === "string") {
		return (data as { error: string }).error;
	}
	return fallback;
}

function busyReasonsOf(data: unknown): string[] {
	if (data && typeof data === "object" && Array.isArray((data as { busyReasons?: unknown }).busyReasons)) {
		return ((data as { busyReasons: unknown[] }).busyReasons).filter((r): r is string => typeof r === "string");
	}
	return [];
}

async function syncElectronWorkspace(workspaceId: string): Promise<void> {
	try {
		if (typeof window === "undefined") return;
		const sync = (window as { lh?: { workspace?: { sync?: (p: { workspaceId: string }) => Promise<void> } } }).lh?.workspace?.sync;
		if (typeof sync === "function") await sync({ workspaceId });
	} catch {
		/* Electron sync is best-effort — the server truth already applied. */
	}
}

function navigateHome(): void {
	try {
		if (typeof window !== "undefined") window.location.assign("/");
	} catch {
		/* navigation unavailable (test DOM) — state already reconciled */
	}
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
	const [activeId, setActiveId] = useState<string>(() => getActiveClientWorkspaceId());
	const [epoch, setEpoch] = useState(0);
	const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
	const [archived, setArchived] = useState<ArchivedWorkspaceRecord[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [busyReasons, setBusyReasons] = useState<string[]>([]);
	const [modalOpen, setModalOpen] = useState(false);
	const [modalTab, setModalTab] = useState<WorkspaceManagerTab>("workspaces");

	const activeIdRef = useRef(activeId);
	const epochRef = useRef(epoch);

	const applyList = useCallback((data: WorkspacesListData) => {
		activeIdRef.current = data.activeId;
		epochRef.current = data.epoch;
		setActiveId(data.activeId);
		setEpoch(data.epoch);
		setWorkspaces(data.workspaces);
		setArchived(data.archived);
		setActiveClientWorkspaceId(data.activeId);
	}, []);

	const load = useCallback(async () => {
		try {
			const res = await fetch("/api/workspaces", { cache: "no-store" });
			const data: unknown = await res.json().catch(() => null);
			const list = asListData(data);
			if (!res.ok || !list) throw new Error(errorMessage(data, "Could not load workspaces."));
			applyList(list);
			setError(null);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not load workspaces.");
		} finally {
			setLoading(false);
		}
	}, [applyList]);

	useEffect(() => {
		void load();
	}, [load]);

	// Multi-tab SSE: a switch made anywhere else reloads this tab cleanly.
	useServerEvent("workspace-changed", (event) => {
		if (event.workspaceId === activeIdRef.current && event.epoch <= epochRef.current) return;
		activeIdRef.current = event.workspaceId;
		setActiveId(event.workspaceId);
		setActiveClientWorkspaceId(event.workspaceId);
		if (event.epoch > epochRef.current) {
			epochRef.current = event.epoch;
			setEpoch(event.epoch);
		}
		void (async () => {
			await syncElectronWorkspace(event.workspaceId);
			navigateHome();
		})();
	});

	const openModal = useCallback((initialTab: WorkspaceManagerTab = "workspaces") => {
		setModalTab(initialTab);
		setModalOpen(true);
	}, []);

	const closeModal = useCallback(() => {
		setModalOpen(false);
	}, []);

	const switchWorkspace = useCallback(async (id: string): Promise<SwitchWorkspaceResult> => {
		let res: Response;
		let data: unknown;
		try {
			res = await fetch("/api/workspaces/switch", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ id }),
			});
			data = await res.json().catch(() => null);
		} catch {
			const message = "Could not switch workspace — network error.";
			setError(message);
			setBusyReasons([]);
			return { ok: false, error: message, busyReasons: [] };
		}
		if (res.status === 409) {
			const reasons = busyReasonsOf(data);
			const message = errorMessage(data, "This workspace still has running activity. Wait for it to finish, then try again.");
			setBusyReasons(reasons);
			setError(message);
			return { ok: false, error: message, busyReasons: reasons };
		}
		if (!res.ok) {
			const message = errorMessage(data, "Could not switch workspace.");
			setError(message);
			setBusyReasons([]);
			return { ok: false, error: message, busyReasons: [] };
		}
		setBusyReasons([]);
		setError(null);
		const list = asListData(data);
		if (list) {
			applyList(list);
		} else {
			activeIdRef.current = id;
			setActiveId(id);
			setActiveClientWorkspaceId(id);
		}
		await syncElectronWorkspace(list?.activeId ?? id);
		setModalOpen(false);
		navigateHome();
		return { ok: true };
	}, [applyList]);

	const request = useCallback(async (url: string, init?: RequestInit) => {
		const res = await fetch(url, init);
		const data: unknown = await res.json().catch(() => null);
		return { res, data };
	}, []);

	const fail = useCallback((data: unknown, fallback: string) => {
		const reasons = busyReasonsOf(data);
		const message = errorMessage(data, fallback);
		setBusyReasons(reasons);
		setError(message);
		return { ok: false as const, error: message, busyReasons: reasons };
	}, []);

	const createWorkspace = useCallback(async (
		input: CreateWorkspaceInput,
		options?: { switchTo?: boolean },
	): Promise<CreateWorkspaceResult> => {
		let res: Response;
		let data: unknown;
		try {
			({ res, data } = await request("/api/workspaces", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ name: input.name, mode: input.mode, sourceId: input.sourceId, authMode: input.authMode }),
			}));
		} catch {
			return fail(null, "Could not create the workspace — network error.");
		}
		if (!res.ok) return fail(data, "Could not create the workspace.");
		const workspace = (data as { workspace?: WorkspaceSummary } | null)?.workspace as WorkspaceSummary;
		setBusyReasons([]);
		setError(null);
		await load();
		const switchTo = options?.switchTo ?? input.switchTo ?? input.switchAfterCreate ?? false;
		if (switchTo && workspace?.id) {
			const switchResult = await switchWorkspace(workspace.id);
			return { ok: true, workspace, switchResult };
		}
		return { ok: true, workspace };
	}, [fail, load, request, switchWorkspace]);

	const updateWorkspace = useCallback(async (id: string, input: UpdateWorkspaceInput): Promise<WorkspaceResult> => {
		let res: Response;
		let data: unknown;
		try {
			({ res, data } = await request(`/api/workspaces/${encodeURIComponent(id)}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(input),
			}));
		} catch {
			return fail(null, "Could not update the workspace — network error.");
		}
		if (!res.ok) return fail(data, "Could not update the workspace.");
		const workspace = (data as { workspace?: WorkspaceSummary } | null)?.workspace as WorkspaceSummary;
		setBusyReasons([]);
		setError(null);
		await load();
		return { ok: true, workspace };
	}, [fail, load, request]);

	const archiveWorkspace = useCallback(async (id: string): Promise<ArchiveWorkspaceResult> => {
		let res: Response;
		let data: unknown;
		try {
			({ res, data } = await request(`/api/workspaces/${encodeURIComponent(id)}`, { method: "DELETE" }));
		} catch {
			return fail(null, "Could not archive the workspace — network error.");
		}
		if (!res.ok) return fail(data, "Could not archive the workspace.");
		const archivedRecord = (data as { archived?: ArchivedWorkspaceRecord } | null)?.archived as ArchivedWorkspaceRecord;
		setBusyReasons([]);
		setError(null);
		await load();
		return { ok: true, archived: archivedRecord };
	}, [fail, load, request]);

	const restoreWorkspace = useCallback(async (archiveId: string): Promise<WorkspaceResult> => {
		let res: Response;
		let data: unknown;
		try {
			({ res, data } = await request(`/api/workspaces/${encodeURIComponent(archiveId)}/restore`, { method: "POST" }));
		} catch {
			return fail(null, "Could not restore the workspace — network error.");
		}
		if (!res.ok) return fail(data, "Could not restore the workspace.");
		const workspace = (data as { workspace?: WorkspaceSummary } | null)?.workspace as WorkspaceSummary;
		setBusyReasons([]);
		setError(null);
		await load();
		return { ok: true, workspace };
	}, [fail, load, request]);

	const permanentlyDeleteWorkspace = useCallback(async (archiveId: string): Promise<PermanentlyDeleteWorkspaceResult> => {
		let res: Response;
		let data: unknown;
		try {
			({ res, data } = await request(`/api/workspaces/${encodeURIComponent(archiveId)}?permanent=1`, { method: "DELETE" }));
		} catch {
			return fail(null, "Could not delete the workspace permanently — network error.");
		}
		if (!res.ok) return fail(data, "Could not delete the workspace permanently.");
		setBusyReasons([]);
		setError(null);
		await load();
		return { ok: true, archiveId: (data as { archiveId?: string } | null)?.archiveId ?? archiveId };
	}, [fail, load, request]);

	const value = useMemo<WorkspacesContextValue>(() => ({
		activeId,
		epoch,
		workspaces,
		archived,
		loading,
		error,
		busyReasons,
		modalOpen,
		modalTab,
		openModal,
		closeModal,
		switchWorkspace,
		createWorkspace,
		updateWorkspace,
		archiveWorkspace,
		restoreWorkspace,
		permanentlyDeleteWorkspace,
		refresh: load,
	}), [
		activeId, epoch, workspaces, archived, loading, error, busyReasons, modalOpen, modalTab,
		openModal, closeModal, switchWorkspace, createWorkspace, updateWorkspace, archiveWorkspace,
		restoreWorkspace, permanentlyDeleteWorkspace, load,
	]);

	return (
		<WorkspacesContext.Provider value={value}>
			{children}
			<WorkspaceManagerModal />
		</WorkspacesContext.Provider>
	);
}
