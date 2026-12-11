"use client";

import { useEffect, useState, type ReactElement, type ReactNode } from "react";
import { HostDialog } from "@/components/host-dialog";
import type { ChatDeleteMode, ChatListItem, WorkspaceDirectoryEntry, WorkspaceRecord } from "@/src/core";

/** The graph-traces checkbox copy (owner, 2026-09-24 flow rework — was
 *  the delete-nodes option's body in the two-button design): the
 *  graph-touching consequence says so, shared-topic survival included.
 *  Exported pure for render pins: the copy is design, not implementation. */
export const TRACES_COPY = {
	testid: "delete-traces",
	checkbox: "delete-traces-checkbox",
	title: "Also remove its graph traces",
	body: "This session’s topics, links, and events leave the graph too. Topics other sessions or imported notes also cover survive; topics only this session created are removed entirely.",
};

/**
 * Session deletion (wave 6 chunk A; owner flow rework 2026-09-24) — THE
 * destructive-confirmation surface, portaled z-50 like the setup dialog,
 * now in the node dialog's shape (the two must read as one design):
 *
 *   - red title "Delete session?" in the abort-turn look (owner, 2026-10-13
 *     polish: text-sm font-semibold JetBrains Mono via the UI default —
 *     the serif display title is gone), the session name below it in
 *     JetBrains Mono at normal text-sm size (was sized-up text-lg), no
 *     code-block chrome;
 *   - ONE unchecked-by-default checkbox "Also remove its graph traces"
 *     (unchecked = preserve-graph: the session record, its jobs, and its
 *     extraction bookkeeping die; the graph keeps every contribution.
 *     checked = delete-nodes: the session's ledger traces go too);
 *   - a bottom row Cancel + destructive-red Delete, exactly the node
 *     dialog's pair.
 *
 * Retryable failures render honestly with a Try-again: 409 turn_in_flight /
 * jobs_running ("wait for running work") and 503 extraction_winding_down
 * ("in a moment") both clear on their own — the server's error line is
 * already written for the user; we show it verbatim. Try-again is just
 * Delete pressed again — the mode re-derives from the checkbox.
 */
export function DeleteSessionDialog({
	chat,
	onClose,
	onDeleted,
}: {
	/** The session up for deletion; null = closed. */
	chat: Pick<ChatListItem, "id" | "title"> | null;
	onClose: () => void;
	/** Success path — the sidebar owns navigation + list patching. */
	onDeleted: (id: string, mode: ChatDeleteMode, graphRevision: number) => void;
}) {
	const [traces, setTraces] = useState(false);
	const [busy, setBusy] = useState(false);
	// Retry IS pressing Delete again: the mode always derives from the
	// checkbox's current state (a toggle between failure and retry is a
	// change of intent, honored as such — the checkbox is disabled while
	// busy, so no mid-flight switches).
	const [failure, setFailure] = useState<{ code: string; error: string } | null>(null);

	// Fresh state per session: closing resets, opening a new chat starts clean.
	useEffect(() => {
		if (!chat) {
			setTraces(false);
			setBusy(false);
			setFailure(null);
		}
	}, [chat]);

	const run = async () => {
		if (!chat || busy) return;
		const mode: ChatDeleteMode = traces ? "delete-nodes" : "preserve-graph";
		setBusy(true);
		setFailure(null);
		try {
			const res = await fetch(`/api/chats/${chat.id}?mode=${mode}`, { method: "DELETE" });
			const body = (await res.json()) as {
				ok?: boolean;
				error?: string;
				code?: string;
				graphRevision?: number;
			};
			if (!res.ok) {
				// 409 (turn/jobs running) and 503 (extraction winding down) are
				// both retryable — keep the dialog open, show the server's line.
				setFailure({ code: body.code ?? "error", error: body.error ?? `Delete failed (${res.status})` });
				setBusy(false);
				return;
			}
			onDeleted(chat.id, mode, body.graphRevision ?? 0);
		} catch {
			setFailure({ code: "network", error: "Delete failed — network error. Try again." });
			setBusy(false);
		}
	};

	if (!chat) return null;

	return <DeleteSessionBody
				chat={chat}
				traces={traces}
				busy={busy}
				failure={failure}
				onTraces={(next) => setTraces(next)}
				onClose={onClose}
				onRun={() => void run()}
				renderFrame={(frame) => <HostDialog open frame={frame} onClose={() => {
					if (busy) return "blocked";
					onClose(); return "closed";
				}} backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80" }}>{frame.props.children}</HostDialog>}
			/>;
}

/** The dialog's pure body — exported for SSR pins (the settings-dialog /
 *  node-dialog body pattern). The wrapper owns state + effects + portal. */
export function DeleteSessionBody({
	chat,
	traces,
	busy,
	failure,
	onTraces,
	onClose,
	onRun,
	renderFrame,
}: {
	chat: Pick<ChatListItem, "id" | "title">;
	/** The graph-traces checkbox — unchecked by default (preserve-graph). */
	traces: boolean;
	busy: boolean;
	failure: { code: string; error: string } | null;
	onTraces: (next: boolean) => void;
	onClose: () => void;
	onRun: () => void;
	renderFrame?: (frame: ReactElement<{ children: ReactNode }>) => ReactNode;
}) {
	const frame = (
		<div
			role="dialog"
			aria-modal="true"
			aria-label="Delete session"
			data-testid="delete-session-dialog"
			onClick={(e) => e.stopPropagation()}
			className="w-[32rem] max-w-[calc(100vw-2rem)] rounded-xl border bg-card p-5 shadow-xl"
		>
			<h2 className="text-sm font-semibold text-destructive">Delete session?</h2>
			{/* The session name below the title in JetBrains Mono (owner,
			    2026-09-24): no code-block chrome — the font already says
			    code. Owner, 2026-10-13 polish: normal text-sm size (was
			    sized-up text-lg), still white. Same shape as the node
			    dialog. */}
			<div className="mt-1.5">
				<code data-testid="session-name-code" className="font-mono text-sm text-foreground">
					{chat.title}
				</code>
			</div>
			<p className="mt-2 text-sm text-muted-foreground">
				This permanently removes the session — its messages, background jobs, and extraction records. Everything
				it added to the graph stays unless you check below. This cannot be undone.
			</p>
			<label
				data-testid={TRACES_COPY.testid}
				className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/60 px-4 py-3"
			>
				<input
					type="checkbox"
					data-testid={TRACES_COPY.checkbox}
					checked={traces}
					onChange={(e) => onTraces(e.target.checked)}
					disabled={busy}
					className="mt-0.5 size-4 shrink-0 accent-primary"
				/>
				<span className="min-w-0">
					<span className="block text-sm text-foreground">{TRACES_COPY.title}</span>
					<span className="mt-1 block text-xs text-muted-foreground">{TRACES_COPY.body}</span>
				</span>
			</label>
			{failure && (
				<div
					role="alert"
					data-testid="delete-failure"
					className="mt-3 rounded-sm border border-border/60 px-3 py-2 text-xs"
				>
					<span className="text-foreground">{failure.error}</span>
					<button
						type="button"
						data-testid="delete-retry"
						onClick={onRun}
						disabled={busy}
						className="ml-3 text-xs text-foreground underline-offset-2 hover:underline disabled:opacity-40"
					>
						Try again
					</button>
				</div>
			)}
			{/* The node dialog's exact bottom row: quiet Cancel, destructive
			    red Delete (border + text, fill on hover — the app's
			    established destructive pair). */}
			<div className="mt-4 flex justify-end gap-2">
				<button
					type="button"
					data-testid="delete-cancel"
					onClick={onClose}
					disabled={busy}
					className="rounded-sm px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
				>
					Cancel
				</button>
				<button
					type="button"
					data-testid="delete-confirm"
					onClick={onRun}
					disabled={busy}
					className="rounded-sm border border-destructive/50 bg-destructive/10 px-3 py-1.5 text-xs text-destructive transition-colors hover:bg-destructive/20 disabled:opacity-40"
				>
					{busy ? "Deleting…" : "Delete"}
				</button>
			</div>
		</div>
	);
	return renderFrame ? renderFrame(frame) : frame;
}

/** Shared fetch-DELETE confirm flow: busy/failure state, HostDialog, close-blocking while busy. */
function ConfirmDeleteDialog({
	entity,
	url,
	failureFallback,
	onClose,
	onDeleted,
	renderBody,
}: {
	entity: { id: string } | null;
	url: string;
	failureFallback: string;
	onClose: () => void;
	onDeleted: (id: string) => void;
	renderBody: (state: {
		busy: boolean;
		failure: string | null;
		onClose: () => void;
		onRun: () => void;
	}) => ReactNode;
}) {
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<string | null>(null);

	useEffect(() => {
		setBusy(false);
		setFailure(null);
	}, [entity?.id]);

	if (!entity) return null;

	const onRun = async () => {
		if (busy) return;
		setBusy(true);
		setFailure(null);
		try {
			const res = await fetch(url, { method: "DELETE" });
			if (!res.ok) {
				const body = (await res.json().catch(() => ({}))) as { error?: string };
				setFailure(body.error || `${failureFallback} (${res.status})`);
				setBusy(false);
				return;
			}
			onDeleted(entity.id);
			onClose();
		} catch (error) {
			setFailure(error instanceof Error ? error.message : failureFallback);
			setBusy(false);
		}
	};

	return (
		<HostDialog
			open
			onClose={() => {
				if (busy) return "blocked";
				onClose();
				return "closed";
			}}
			backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80" }}
		>
			{renderBody({ busy, failure, onClose, onRun: () => void onRun() })}
		</HostDialog>
	);
}

/** Shared pure body of the confirm-delete dialogs. */
function ConfirmDeleteBody({
	testId,
	heading,
	name,
	description,
	busy,
	failure,
	onClose,
	onRun,
}: {
	testId: string;
	heading: string;
	name: string;
	description: string;
	busy: boolean;
	failure: string | null;
	onClose: () => void;
	onRun: () => void;
}) {
	return (
		<div data-testid={testId} className="w-[420px] max-w-[calc(100vw-2rem)] select-none p-5 rounded-xl border bg-card shadow-2xl">
			<h2 className="text-sm font-semibold text-destructive">{heading}</h2>
			<p className="mt-1 truncate font-mono text-sm text-muted-foreground">{name}</p>
			<p className="mt-2 text-xs text-muted-foreground">{description}</p>
			{failure && (
				<div role="alert" className="mt-3 rounded border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
					{failure}
				</div>
			)}
			<div className="mt-4 flex justify-end gap-2">
				<button
					type="button"
					onClick={onClose}
					disabled={busy}
					className="rounded-sm px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40 cursor-pointer"
				>
					Cancel
				</button>
				<button
					type="button"
					onClick={onRun}
					disabled={busy}
					className="rounded-sm border border-destructive/50 bg-destructive/10 px-3 py-1.5 text-xs text-destructive transition-colors hover:bg-destructive/20 disabled:opacity-40 cursor-pointer"
				>
					{busy ? "Deleting…" : "Delete"}
				</button>
			</div>
		</div>
	);
}

export function DeleteWorkspaceDialog({
	workspace,
	onClose,
	onDeleted,
}: {
	workspace: { id: string; title: string } | null;
	onClose: () => void;
	onDeleted: (id: string) => void;
}) {
	return (
		<ConfirmDeleteDialog
			entity={workspace}
			url={workspace ? `/api/workspaces/${encodeURIComponent(workspace.id)}` : ""}
			failureFallback="Failed to delete workspace"
			onClose={onClose}
			onDeleted={onDeleted}
			renderBody={(state) => workspace && <DeleteWorkspaceBody workspace={workspace} {...state} />}
		/>
	);
}

export function DeleteWorkspaceBody({
	workspace,
	busy,
	failure,
	onClose,
	onRun,
}: {
	workspace: { id: string; title: string };
	busy: boolean;
	failure: string | null;
	onClose: () => void;
	onRun: () => void;
}) {
	return (
		<ConfirmDeleteBody
			testId="delete-workspace-dialog"
			heading="Delete workspace?"
			name={workspace.title}
			description="This will permanently delete this workspace and its saved state."
			busy={busy}
			failure={failure}
			onClose={onClose}
			onRun={onRun}
		/>
	);
}

export function DeletePluginPageDialog({
	page,
	onClose,
	onDeleted,
}: {
	page: { id: string; title: string; pluginId: string } | null;
	onClose: () => void;
	onDeleted: (id: string) => void;
}) {
	return (
		<ConfirmDeleteDialog
			entity={page}
			url={page ? `/api/plugin-pages/${encodeURIComponent(page.id)}` : ""}
			failureFallback="Failed to remove plugin page"
			onClose={onClose}
			onDeleted={onDeleted}
			renderBody={(state) => page && <DeletePluginPageBody page={page} {...state} />}
		/>
	);
}

export function DeletePluginPageBody({
	page,
	busy,
	failure,
	onClose,
	onRun,
}: {
	page: { id: string; title: string };
	busy: boolean;
	failure: string | null;
	onClose: () => void;
	onRun: () => void;
}) {
	return (
		<ConfirmDeleteBody
			testId="delete-plugin-page-dialog"
			heading="Delete list entry?"
			name={page.title}
			description="This only removes the entry from the sidebar list. The plugin and its data are not affected, and you can open it again from Activities."
			busy={busy}
			failure={failure}
			onClose={onClose}
			onRun={onRun}
		/>
	);
}
