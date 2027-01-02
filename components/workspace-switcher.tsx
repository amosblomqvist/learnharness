"use client";

/**
 * Workspace chrome (workspaces wave, Phase 3A): the sidebar-footer switcher
 * (upward popover), the collapsed-rail button that keeps switching one click
 * away with the sidebar closed, and the manager modal (list, create, archive
 * / restore / permanent-delete) rendered by WorkspaceProvider.
 *
 * All three read the workspace context optionally: rendered outside a
 * WorkspaceProvider (unit fixtures) they render nothing / a closed dialog
 * instead of throwing.
 */

import { useEffect, useId, useRef, useState } from "react";
import { ArchiveIcon, CheckIcon, ChevronDownIcon, ChevronUpIcon, KeyRoundIcon, LayersIcon, PlusIcon, RotateCcwIcon, Trash2Icon } from "lucide-react";
import type { ArchivedWorkspaceRecord, CreateWorkspaceMode, WorkspaceAuthMode, WorkspaceSummary } from "@/src/core";
import { HostDialog } from "@/components/host-dialog";
import { InteractionLayersProvider, useOptionalInteractionLayers } from "@/components/interaction-layers";
import { MenuShell } from "@/components/menu-shell";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/hint";
import { Input } from "@/components/ui/input";
import { useOptionalWorkspaces, type WorkspaceManagerTab, type WorkspacesContextValue } from "@/components/workspaces";
import { cn } from "@/lib/utils";

/** Subsequence fuzzy match (the sidebar search's law): every query character
 *  must appear in order — "alpha" finds "Alpha Team", scattered hits count. */
export function fuzzyWorkspaceMatch(query: string, text: string): boolean {
	const q = query.trim().toLowerCase();
	if (!q) return true;
	const haystack = text.toLowerCase();
	let qi = 0;
	for (const ch of haystack) {
		if (ch === q[qi]) qi++;
		if (qi >= q.length) return true;
	}
	return qi >= q.length;
}

function authBadgeLabel(authMode: WorkspaceAuthMode): string {
	return authMode === "isolated" ? "Isolated keys" : "Shared keys";
}

function countsLabel(w: WorkspaceSummary): string {
	return `${w.sessionCount} sessions · ${w.nodeCount} nodes`;
}

function formatArchivedDate(iso: string): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return iso;
	const yyyy = date.getFullYear();
	const mm = String(date.getMonth() + 1).padStart(2, "0");
	const dd = String(date.getDate()).padStart(2, "0");
	return `${yyyy}-${mm}-${dd}`;
}

/** The context a switcher surface consumes, with safe defaults when a test
 *  supplies a partial override (or no provider is mounted at all). */
function useResolvedWorkspaceState(override?: Partial<WorkspacesContextValue> | null): WorkspacesContextValue {
	const noopFail = async () => ({ ok: false as const, error: "Workspaces are unavailable.", busyReasons: [] });
	const ctx = useOptionalWorkspaces();
	const merged: Partial<WorkspacesContextValue> = { ...(ctx ?? {}), ...(override ?? {}) };
	return {
		activeId: merged.activeId ?? "default",
		epoch: merged.epoch ?? 0,
		workspaces: merged.workspaces ?? [],
		archived: merged.archived ?? [],
		loading: merged.loading ?? false,
		error: merged.error ?? null,
		busyReasons: merged.busyReasons ?? [],
		modalOpen: merged.modalOpen ?? false,
		modalTab: merged.modalTab ?? "workspaces",
		openModal: merged.openModal ?? (() => {}),
		closeModal: merged.closeModal ?? (() => {}),
		switchWorkspace: merged.switchWorkspace ?? (async () => noopFail()),
		createWorkspace: merged.createWorkspace ?? (async () => noopFail()),
		updateWorkspace: merged.updateWorkspace ?? (async () => noopFail()),
		archiveWorkspace: merged.archiveWorkspace ?? (async () => noopFail()),
		restoreWorkspace: merged.restoreWorkspace ?? (async () => noopFail()),
		permanentlyDeleteWorkspace: merged.permanentlyDeleteWorkspace ?? (async (archiveId: string) => ({ ok: true as const, archiveId })),
		refresh: merged.refresh ?? (async () => {}),
	};
}

function activeWorkspaceOf(state: Pick<WorkspacesContextValue, "activeId" | "workspaces">): WorkspaceSummary | undefined {
	return state.workspaces.find((w) => w.id === state.activeId) ?? state.workspaces.find((w) => w.active);
}

// ─── WorkspaceSwitcher (expanded sidebar footer) ────────────────────────────

export interface WorkspaceSwitcherProps {
	state?: Partial<WorkspacesContextValue> | null;
}

export function WorkspaceSwitcher(props: WorkspaceSwitcherProps = {}) {
	const controller = useOptionalInteractionLayers();
	if (!controller) {
		return (
			<InteractionLayersProvider>
				<WorkspaceSwitcherInner {...props} />
			</InteractionLayersProvider>
		);
	}
	return <WorkspaceSwitcherInner {...props} />;
}

function WorkspaceSwitcherInner({ state: override }: WorkspaceSwitcherProps) {
	const ctx = useOptionalWorkspaces();
	const state = useResolvedWorkspaceState(override);
	const [menuOpen, setMenuOpen] = useState(false);
	const [busyError, setBusyError] = useState<string | null>(null);
	const [busyReasons, setBusyReasons] = useState<string[]>([]);
	const anchorRef = useRef<HTMLButtonElement>(null);

	if (!ctx && !override) return null;

	const active = activeWorkspaceOf(state);
	const activeName = active?.name ?? state.activeId;

	const doSwitch = async (w: WorkspaceSummary) => {
		if (w.active || w.id === state.activeId) {
			setMenuOpen(false);
			return;
		}
		const result = await state.switchWorkspace(w.id);
		if (!result.ok) {
			setBusyError(result.error);
			setBusyReasons(result.busyReasons);
			return;
		}
		setBusyError(null);
		setBusyReasons([]);
		setMenuOpen(false);
	};

	return (
		<>
			<button
				ref={anchorRef}
				type="button"
				data-testid="workspace-switcher"
				aria-haspopup="menu"
				aria-expanded={menuOpen}
				aria-label={`Switch workspace: ${activeName}`}
				title={`Workspace: ${activeName}`}
				onClick={() => {
					setBusyError(null);
					setBusyReasons([]);
					setMenuOpen((v) => !v);
				}}
				className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
			>
				<LayersIcon className="size-3.5 shrink-0" aria-hidden="true" />
				<span className="min-w-0 flex-1 truncate">{activeName}</span>
				{active?.authMode === "isolated" && (
					<KeyRoundIcon className="size-3 shrink-0" aria-label="Isolated keys" />
				)}
				{menuOpen
					? <ChevronUpIcon className="size-3 shrink-0" aria-hidden="true" />
					: <ChevronDownIcon className="size-3 shrink-0" aria-hidden="true" />}
			</button>
			{menuOpen && (
				<MenuShell
					anchorRef={anchorRef}
					testid="workspace-switcher-menu"
					menuLabel="Workspaces"
					preferredSide="up"
					align="left"
					menuClass="flex w-72 flex-col gap-0.5 rounded-xl border bg-card p-2 text-xs shadow-xl"
					onClose={() => {
						setMenuOpen(false);
						return "closed";
					}}
				>
					{state.workspaces.map((w) => (
						<button
							key={w.id}
							type="button"
							data-testid={`workspace-menu-switch-${w.id}`}
							aria-label={w.active ? `${w.name} (active)` : `Switch to ${w.name}`}
							onClick={() => void doSwitch(w)}
							className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
						>
							{w.active ? (
								<CheckIcon className="size-3.5 shrink-0" aria-label="Active workspace" />
							) : (
								<span className="size-3.5 shrink-0" aria-hidden="true" />
							)}
							<span className="min-w-0 flex-1">
								<span className="flex items-center gap-1.5">
									<span className="truncate">{w.name}</span>
									{w.authMode === "isolated" && <KeyRoundIcon className="size-3 shrink-0 text-muted-foreground" aria-label="Isolated keys" />}
								</span>
								<span className="block truncate text-muted-foreground">{countsLabel(w)}</span>
							</span>
						</button>
					))}
					{(busyError || busyReasons.length > 0) && (
						<div role="alert" data-testid="workspace-switcher-busy" className="mx-1 my-1 rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-destructive">
							<div>{busyReasons.length > 0 ? "Finish or stop active work before switching:" : busyError}</div>
							{busyReasons.map((reason) => (
								<div key={reason}>{reason}</div>
							))}
						</div>
					)}
					<div className="my-1 border-t border-border/60" aria-hidden="true" />
					<button
						type="button"
						data-testid="workspace-new"
						onClick={() => {
							setMenuOpen(false);
							state.openModal("create");
						}}
						className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
					>
						<PlusIcon className="size-3.5 shrink-0" aria-hidden="true" />
						New workspace…
					</button>
					<button
						type="button"
						data-testid="workspace-manage"
						onClick={() => {
							setMenuOpen(false);
							state.openModal("workspaces");
						}}
						className="flex items-center rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
					>
						Manage workspaces…
					</button>
				</MenuShell>
			)}
		</>
	);
}

// ─── CollapsedWorkspaceButton (collapsed sidebar rail / header) ─────────────

/** Compact icon button for when the sidebar is collapsed: the tooltip names
 *  the active workspace and its shortcut, and the click opens the manager
 *  modal — switching workspaces is never hidden behind opening the sidebar. */
export function CollapsedWorkspaceButton() {
	const ctx = useOptionalWorkspaces();
	if (!ctx) return null;
	const active = activeWorkspaceOf(ctx);
	const name = active?.name ?? ctx.activeId;
	const label = `Workspace: ${name} (Mod+Shift+W)`;
	return (
		<Hint label={`Workspace: ${name}`} action="switch-workspace" side="bottom">
			<Button
				type="button"
				variant="ghost"
				size="icon"
				data-testid="workspace-collapsed-button"
				title={label}
				aria-label={label}
				onClick={() => ctx.openModal()}
				className="lh-no-drag shrink-0"
			>
				<LayersIcon className="size-4" aria-hidden="true" />
			</Button>
		</Hint>
	);
}

// ─── WorkspaceManagerModal ──────────────────────────────────────────────────

export interface WorkspaceManagerModalProps {
	/** Defaults to the context's modalOpen. */
	open?: boolean;
	/** Defaults to the context's closeModal. */
	onClose?: () => void;
	/** Defaults to the context's modalTab. */
	initialTab?: WorkspaceManagerTab;
	/** Partial context override — test/isolation seam; the provider renders
	 *  with no props and everything comes from the context. */
	state?: Partial<WorkspacesContextValue> | null;
}

export function WorkspaceManagerModal(props: WorkspaceManagerModalProps = {}) {
	const controller = useOptionalInteractionLayers();
	if (!controller) {
		return (
			<InteractionLayersProvider>
				<WorkspaceManagerModalInner {...props} />
			</InteractionLayersProvider>
		);
	}
	return <WorkspaceManagerModalInner {...props} />;
}

const CREATE_MODE_OPTIONS: { value: CreateWorkspaceMode; label: string; hint: string }[] = [
	{ value: "fresh", label: "Start fresh", hint: "An empty workspace." },
	{ value: "copy-settings", label: "Copy settings & themes", hint: "Settings and themes only — no chats." },
	{ value: "clone", label: "Clone existing workspace", hint: "Chats, graph, prompts and plugin state too." },
];

function WorkspaceManagerModalInner(props: WorkspaceManagerModalProps) {
	const state = useResolvedWorkspaceState(props.state);
	const headingId = useId();
	const open = props.open ?? state.modalOpen;
	const initialTab: WorkspaceManagerTab = props.initialTab ?? state.modalTab;
	const close = props.onClose ?? state.closeModal;

	const [view, setView] = useState<"list" | "create">("list");
	const [query, setQuery] = useState("");
	const [localError, setLocalError] = useState<string | null>(null);
	const [localBusy, setLocalBusy] = useState<string[]>([]);
	const [renamingId, setRenamingId] = useState<string | null>(null);
	const [renameDraft, setRenameDraft] = useState("");
	const [archivingId, setArchivingId] = useState<string | null>(null);
	const [deletingArchiveId, setDeletingArchiveId] = useState<string | null>(null);
	const [deleteConfirm, setDeleteConfirm] = useState("");
	const [createName, setCreateName] = useState("");
	const [createMode, setCreateMode] = useState<CreateWorkspaceMode>("fresh");
	const [createSourceId, setCreateSourceId] = useState("");
	const [createAuthMode, setCreateAuthMode] = useState<WorkspaceAuthMode>("shared");

	useEffect(() => {
		if (!open) return;
		setView(initialTab === "create" ? "create" : "list");
		setLocalError(null);
		setLocalBusy([]);
		setRenamingId(null);
		setArchivingId(null);
		setDeletingArchiveId(null);
		setDeleteConfirm("");
		setCreateSourceId((prev) => prev || state.activeId);
		// Only on the open transition — state identity changes every render
		// of the provider and must not reset the user's typing.
	}, [open, initialTab]);

	useEffect(() => {
		if (createSourceId) return;
		if (state.workspaces.some((w) => w.id === state.activeId)) setCreateSourceId(state.activeId);
		else if (state.workspaces[0]) setCreateSourceId(state.workspaces[0].id);
	}, [state.activeId, state.workspaces, createSourceId]);

	const busyReasons = localBusy.length > 0 ? localBusy : state.busyReasons;
	const bannerError = localError ?? (busyReasons.length === 0 ? state.error : null);

	const noteFailure = (error: string, reasons: string[]) => {
		setLocalError(error);
		setLocalBusy(reasons);
	};
	const clearFailure = () => {
		setLocalError(null);
		setLocalBusy([]);
	};

	const doSwitch = async (id: string) => {
		clearFailure();
		const result = await state.switchWorkspace(id);
		if (!result.ok) noteFailure(result.error, result.busyReasons);
	};

	const doRename = async (w: WorkspaceSummary) => {
		const name = renameDraft.trim();
		if (!name || name === w.name) {
			setRenamingId(null);
			return;
		}
		clearFailure();
		const result = await state.updateWorkspace(w.id, { name });
		if (!result.ok) {
			noteFailure(result.error, result.busyReasons);
			return;
		}
		setRenamingId(null);
	};

	const doToggleAuth = async (w: WorkspaceSummary) => {
		clearFailure();
		const result = await state.updateWorkspace(w.id, { authMode: w.authMode === "isolated" ? "shared" : "isolated" });
		if (!result.ok) noteFailure(result.error, result.busyReasons);
	};

	const doArchive = async (id: string) => {
		clearFailure();
		const result = await state.archiveWorkspace(id);
		if (!result.ok) {
			noteFailure(result.error, result.busyReasons);
			return;
		}
		setArchivingId(null);
	};

	const doCreate = async (switchTo: boolean) => {
		const name = createName.trim();
		if (!name) {
			noteFailure("Give the new workspace a name.", []);
			return;
		}
		clearFailure();
		const result = await state.createWorkspace({
			name,
			mode: createMode,
			sourceId: createMode === "fresh" ? undefined : createSourceId || undefined,
			authMode: createAuthMode,
		}, { switchTo });
		if (!result.ok) {
			noteFailure(result.error, result.busyReasons);
			return;
		}
		if (result.switchResult && !result.switchResult.ok) {
			noteFailure(result.switchResult.error, result.switchResult.busyReasons);
			return;
		}
		if (result.switchResult?.ok) return; // provider already navigated + closed
		setCreateName("");
		setView("list");
	};

	const doRestore = async (archiveId: string) => {
		clearFailure();
		const result = await state.restoreWorkspace(archiveId);
		if (!result.ok) noteFailure(result.error, result.busyReasons);
	};

	const doPermanentDelete = async (a: ArchivedWorkspaceRecord) => {
		clearFailure();
		const result = await state.permanentlyDeleteWorkspace(a.archiveId);
		if (!result.ok) {
			noteFailure(result.error, result.busyReasons);
			return;
		}
		setDeletingArchiveId(null);
		setDeleteConfirm("");
	};

	const filtered = state.workspaces.filter((w) => fuzzyWorkspaceMatch(query, w.name) || fuzzyWorkspaceMatch(query, w.id));

	return (
		<HostDialog
			open={open}
			onClose={() => {
				close();
				return "closed";
			}}
			aria-labelledby={headingId}
			backdropProps={{
				"data-testid": "workspace-manager-modal",
				className: "fixed inset-0 z-50 flex items-center justify-center bg-black/50",
			}}
			frame={<div
				className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-xl border bg-card p-5 shadow-2xl"
				onClick={(e) => e.stopPropagation()}
			/>}
		>
			<div className="flex flex-col gap-4">
				<div className="flex items-start justify-between gap-3">
					<div className="min-w-0 flex-1">
						<h2 id={headingId} className="text-base font-medium text-card-foreground">Workspaces</h2>
						{view === "list" && (
							<Input
								type="text"
								data-testid="workspace-search"
								value={query}
								onChange={(e) => setQuery(e.target.value)}
								placeholder="Search workspaces…"
								aria-label="Search workspaces"
								className="mt-2 h-8 text-sm"
							/>
						)}
					</div>
					<div className="flex shrink-0 items-center gap-2">
						{view === "list" && (
							<Button type="button" size="sm" data-testid="workspace-new-button" onClick={() => setView("create")}>
								<PlusIcon className="size-3.5" aria-hidden="true" />
								New workspace
							</Button>
						)}
						<Button type="button" variant="ghost" size="sm" data-testid="workspace-close" onClick={() => close()}>
							Close
						</Button>
					</div>
				</div>

				{(bannerError || busyReasons.length > 0) && (
					<div
						role="alert"
						data-testid={busyReasons.length > 0 ? "workspace-busy-alert" : "workspace-action-error"}
						className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
					>
						<div>{busyReasons.length > 0 ? "Finish or stop active work before continuing:" : bannerError}</div>
						{busyReasons.length > 0 && (
							<ul className="mt-1 list-disc pl-5">
								{busyReasons.map((reason) => (
									<li key={reason}>{reason}</li>
								))}
							</ul>
						)}
					</div>
				)}

				{view === "create" ? (
					<form
						className="flex flex-col gap-4"
						data-testid="workspace-create-panel"
						onSubmit={(e) => {
							e.preventDefault();
							void doCreate(true);
						}}
					>
						<div>
							<label htmlFor="workspace-create-name" className="mb-1 block text-sm text-card-foreground">Name</label>
							<Input
								autoFocus
								type="text"
								id="workspace-create-name"
								data-testid="workspace-create-name"
								value={createName}
								onChange={(e) => setCreateName(e.target.value)}
								placeholder="Workspace name"
								className="h-9 text-sm"
							/>
						</div>

						<fieldset>
							<legend className="mb-1.5 text-sm text-card-foreground">How should it start?</legend>
							<div className="flex flex-col gap-1.5">
								{CREATE_MODE_OPTIONS.map((option) => (
									<label
										key={option.value}
										className={cn(
											"flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2 text-sm transition-colors hover:bg-accent",
											createMode === option.value ? "border-border bg-accent text-accent-foreground" : "border-border/60 text-muted-foreground",
										)}
									>
										<input
											type="radio"
											name="workspace-create-mode"
											value={option.value}
											data-testid={`workspace-create-mode-${option.value}`}
											checked={createMode === option.value}
											onChange={() => setCreateMode(option.value)}
											className="mt-0.5"
										/>
										<span>
											<span className="block">{option.label}</span>
											<span className="block text-xs text-muted-foreground">{option.hint}</span>
										</span>
									</label>
								))}
							</div>
						</fieldset>

						{createMode !== "fresh" && (
							<div>
								<label htmlFor="workspace-create-source" className="mb-1 block text-sm text-card-foreground">Source workspace</label>
								<select
									id="workspace-create-source"
									data-testid="workspace-create-source"
									value={createSourceId}
									onChange={(e) => setCreateSourceId(e.target.value)}
									className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground"
								>
									{state.workspaces.map((w) => (
										<option key={w.id} value={w.id}>{w.name}</option>
									))}
								</select>
								<p className="mt-1 text-xs text-muted-foreground">
									Folder access permissions and credentials are never copied — the new workspace
									never inherits folder trust or credential bindings.
								</p>
							</div>
						)}

						<fieldset>
							<legend className="mb-1.5 text-sm text-card-foreground">Credentials</legend>
							<div className="flex flex-col gap-1.5">
								{([
									{ value: "shared", label: "Shared with global keys" },
									{ value: "isolated", label: "Isolated credentials" },
								] as { value: WorkspaceAuthMode; label: string }[]).map((option) => (
									<label
										key={option.value}
										className={cn(
											"flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm transition-colors hover:bg-accent",
											createAuthMode === option.value ? "border-border bg-accent text-accent-foreground" : "border-border/60 text-muted-foreground",
										)}
									>
										<input
											type="radio"
											name="workspace-create-auth"
											value={option.value}
											data-testid={`workspace-create-auth-${option.value}`}
											checked={createAuthMode === option.value}
											onChange={() => setCreateAuthMode(option.value)}
											className="mt-0.5"
										/>
										<span>{option.label}</span>
									</label>
								))}
							</div>
						</fieldset>

						<div className="flex items-center gap-2">
							<Button type="submit" size="sm" data-testid="workspace-create-switch-submit">
								Create &amp; switch
							</Button>
							<Button type="button" variant="outline" size="sm" data-testid="workspace-create-submit" onClick={() => void doCreate(false)}>
								Create
							</Button>
							<Button type="button" variant="ghost" size="sm" data-testid="workspace-create-back" onClick={() => setView("list")}>
								Back to workspaces
							</Button>
						</div>
					</form>
				) : (
					<>
						{state.loading && state.workspaces.length === 0 ? (
							<div className="text-sm text-muted-foreground">Loading workspaces…</div>
						) : filtered.length === 0 ? (
							<div className="text-sm text-muted-foreground">
								{query.trim() ? "No workspaces match." : "No workspaces yet."}
							</div>
						) : (
							<div className="flex flex-col gap-2">
								{filtered.map((w) => {
									const isActive = w.active || w.id === state.activeId;
									const authToggleLabel = w.authMode === "isolated" ? "Switch to shared keys" : "Switch to isolated keys";
									return (
										<div key={w.id} data-testid={`workspace-row-${w.id}`} className="rounded-lg border border-border bg-background px-3 py-2.5">
											<div className="flex flex-wrap items-center gap-2">
												<span className="min-w-0 truncate text-sm font-medium text-foreground">{w.name}</span>
												{isActive && (
													<span className="rounded-full border border-border bg-accent px-1.5 py-0.5 text-[11px] uppercase tracking-wider text-accent-foreground">Active</span>
												)}
												<span className="rounded-full border border-border px-1.5 py-0.5 text-[11px] uppercase tracking-wider text-muted-foreground">
													{authBadgeLabel(w.authMode)}
												</span>
												<span className="text-xs text-muted-foreground">{countsLabel(w)}</span>
											</div>
											<div className="mt-2 flex flex-wrap items-center gap-1.5">
												{!isActive && (
													<Button type="button" size="sm" data-testid={`workspace-switch-${w.id}`} aria-label={`Switch to ${w.name}`} onClick={() => void doSwitch(w.id)}>
														Switch
													</Button>
												)}
												<Button
													type="button"
													variant="outline"
													size="sm"
													data-testid={`workspace-rename-${w.id}`}
													onClick={() => {
														setRenamingId(w.id);
														setRenameDraft(w.name);
													}}
												>
													Rename
												</Button>
												<Button
													type="button"
													variant="outline"
													size="sm"
													data-testid={`workspace-toggle-auth-${w.id}`}
													aria-label={`Toggle Shared/Isolated keys for ${w.name}`}
													title={`Toggle Shared/Isolated keys for ${w.name}`}
													onClick={() => void doToggleAuth(w)}
												>
													{authToggleLabel}
												</Button>
												<Button
													type="button"
													variant="ghost"
													size="sm"
													data-testid={`workspace-archive-${w.id}`}
													disabled={w.id === "default" || isActive}
													title={w.id === "default" ? "The default workspace cannot be archived" : isActive ? "Switch to another workspace first" : `Archive ${w.name}`}
													onClick={() => setArchivingId(w.id)}
													className="text-muted-foreground hover:text-foreground"
												>
													<ArchiveIcon className="size-3.5" aria-hidden="true" />
													Archive
												</Button>
											</div>
											{renamingId === w.id && (
												<div className="mt-2 flex items-center gap-1.5">
													<Input
														autoFocus
														type="text"
														data-testid="workspace-rename-input"
														value={renameDraft}
														onChange={(e) => setRenameDraft(e.target.value)}
														aria-label={`Rename ${w.name}`}
														className="h-8 flex-1 text-sm"
														onKeyDown={(e) => {
															if (e.key === "Enter") void doRename(w);
															if (e.key === "Escape") {
																e.stopPropagation();
																setRenamingId(null);
															}
														}}
													/>
													<Button type="button" size="sm" data-testid="workspace-rename-save" onClick={() => void doRename(w)}>Save</Button>
													<Button type="button" variant="ghost" size="sm" data-testid="workspace-rename-cancel" onClick={() => setRenamingId(null)}>Cancel</Button>
												</div>
											)}
											{archivingId === w.id && (
												<div className="mt-2 rounded-md border border-border bg-accent/40 px-3 py-2 text-sm text-foreground" data-testid={`workspace-archive-confirm-panel-${w.id}`}>
													<p>Archive &ldquo;{w.name}&rdquo;? It moves to Archived and can be restored later.</p>
													<div className="mt-2 flex items-center gap-1.5">
														<Button type="button" size="sm" variant="destructive" data-testid={`workspace-archive-confirm-${w.id}`} onClick={() => void doArchive(w.id)}>
															Archive workspace
														</Button>
														<Button type="button" variant="ghost" size="sm" data-testid={`workspace-archive-cancel-${w.id}`} onClick={() => setArchivingId(null)}>
															Cancel
														</Button>
													</div>
												</div>
											)}
										</div>
									);
								})}
							</div>
						)}

						{state.archived.length > 0 && (
							<div className="flex flex-col gap-2" data-testid="workspace-archived-section">
								<h3 className="text-xs uppercase tracking-widest text-muted-foreground">Archived</h3>
								{state.archived.map((a) => (
									<div key={a.archiveId} data-testid={`workspace-archived-row-${a.archiveId}`} className="rounded-lg border border-border/60 px-3 py-2.5">
										<div className="flex flex-wrap items-center gap-2">
											<span className="min-w-0 truncate text-sm font-medium text-foreground">{a.name}</span>
											<span className="text-xs text-muted-foreground">Archived {formatArchivedDate(a.archivedAt)}</span>
										</div>
										<div className="mt-2 flex flex-wrap items-center gap-1.5">
											<Button type="button" variant="outline" size="sm" data-testid={`workspace-restore-${a.archiveId}`} onClick={() => void doRestore(a.archiveId)}>
												<RotateCcwIcon className="size-3.5" aria-hidden="true" />
												Restore
											</Button>
											<Button
												type="button"
												variant="ghost"
												size="sm"
												data-testid={`workspace-delete-permanent-${a.archiveId}`}
												onClick={() => {
													setDeletingArchiveId(a.archiveId);
													setDeleteConfirm("");
												}}
												className="text-destructive hover:text-destructive"
											>
												<Trash2Icon className="size-3.5" aria-hidden="true" />
												Delete permanently
											</Button>
										</div>
										{deletingArchiveId === a.archiveId && (
											<div className="mt-2 flex flex-col gap-1.5" data-testid={`workspace-delete-confirm-panel-${a.archiveId}`}>
												<label htmlFor={`workspace-delete-confirm-${a.archiveId}`} className="text-sm text-foreground">
													Type {a.name} to confirm permanent deletion.
												</label>
												<div className="flex items-center gap-1.5">
													<Input
														type="text"
														id={`workspace-delete-confirm-${a.archiveId}`}
														data-testid={`workspace-delete-confirm-input-${a.archiveId}`}
														value={deleteConfirm}
														onChange={(e) => setDeleteConfirm(e.target.value)}
														placeholder={a.name}
														aria-label={`Type ${a.name} to confirm`}
														className="h-8 flex-1 text-sm"
													/>
													<Button
														type="button"
														variant="destructive"
														size="sm"
														data-testid={`workspace-delete-permanent-confirm-${a.archiveId}`}
														disabled={deleteConfirm !== a.name}
														onClick={() => void doPermanentDelete(a)}
													>
														Delete permanently
													</Button>
													<Button
														type="button"
														variant="ghost"
														size="sm"
														onClick={() => {
															setDeletingArchiveId(null);
															setDeleteConfirm("");
														}}
													>
														Cancel
													</Button>
												</div>
											</div>
										)}
									</div>
								))}
							</div>
						)}
					</>
				)}
			</div>
		</HostDialog>
	);
}
