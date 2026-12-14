"use client";

import { useEffect, useState, type ReactElement, type ReactNode } from "react";
import { HostDialog } from "@/components/host-dialog";
import { useT, translateEn, type Translate } from "@/components/i18n";
import { DEFAULT_APP_LOCALE, pluralForm, type AppLocale } from "@/src/core";
import type { ChatDeleteMode, ChatListItem, FolderDeletionScope } from "@/src/core";
import type { ChatRecordView } from "@/components/session-kind-catalog";

/** The graph-traces checkbox copy (owner, 2026-09-24 flow rework — was
 *  the purge option's body in the two-button design): the
 *  graph-touching consequence says so, shared-topic survival included.
 *  Exported pure for render pins: the copy is design, not implementation.
 *  The strings resolve through the English fallback so the pins stay
 *  verbatim; the dialog itself resolves them through the live locale. */
export const TRACES_COPY = {
	testid: "delete-traces",
	checkbox: "delete-traces-checkbox",
	title: translateEn("deleteDialog.traces.session.title"),
	body: translateEn("deleteDialog.traces.session.body"),
};

export interface DeleteDialogCopy {
	label: string;
	testid: string;
	heading: string;
	body: string;
	traces: { title: string; body: string } | null;
}

/** The session Delete's wording, resolved through the translation seam. */
export function sessionDeleteCopy(t: Translate): DeleteDialogCopy {
	return {
		label: t("deleteDialog.session.label"),
		testid: "delete-session-dialog",
		heading: t("deleteDialog.session.heading"),
		body: t("deleteDialog.session.body"),
		traces: {
			title: t("deleteDialog.traces.session.title"),
			body: t("deleteDialog.traces.session.body"),
		},
	};
}

export const SESSION_DELETE_COPY: DeleteDialogCopy = sessionDeleteCopy(translateEn);

const countPhrase = (t: Translate, locale: AppLocale, key: string, n: number) =>
	t(`${key}.${pluralForm(locale, n)}`, { count: n });

/** The folder Delete's wording (owner, 2026-11-18): the session dialog's
 *  shape, plural, saying what goes and where notes move. The counts pick
 *  a localized word form through pluralForm (English two categories,
 *  Russian four); the sentence templates live in the catalogs so each
 *  language keeps its own grammar. */
export function folderDeleteCopy(input: { sessions: number; noRecord?: number; subfolders: number; notes: number; parentName: string | null }, t: Translate = translateEn, locale: AppLocale = DEFAULT_APP_LOCALE): DeleteDialogCopy {
	const session = countPhrase(t, locale, "deleteDialog.sessionPhrase", input.sessions);
	const what = input.subfolders
		? t("deleteDialog.listAnd", { a: session, b: countPhrase(t, locale, "deleteDialog.subfolderPhrase", input.subfolders) })
		: session;
	const destination = input.parentName === null
		? t("deleteDialog.topLevel")
		: t("deleteDialog.namedDestination", { name: input.parentName });
	const notes = input.notes
		? ` ${t(`deleteDialog.notesPhrase.${pluralForm(locale, input.notes)}`, { count: input.notes, destination })}`
		: "";
	const allWithoutRecord = input.noRecord === input.sessions;
	const records = allWithoutRecord ? t("deleteDialog.folder.recordsNoRecords") : t("deleteDialog.folder.records");
	const graphNote = allWithoutRecord ? "" : ` ${t("deleteDialog.folder.graphNote")}`;
	return {
		label: t("deleteDialog.folder.label"),
		testid: "delete-folder-dialog",
		heading: t("deleteDialog.folder.heading"),
		body: t("deleteDialog.folder.body", { what, records, graphNote, notes }),
		traces: allWithoutRecord ? null : {
			title: t("deleteDialog.traces.folder.title"),
			body: t("deleteDialog.traces.folder.body"),
		},
	};
}

/** What the dialog offers for a session's record (stage C, owner C4/q52):
 *  the graph keeps its exact copy; a plugin record that declares purge gets
 *  the same checkbox in its own words; an unavailable record shows it
 *  disabled with the reason; a record without purge (or no record —
 *  practice) offers nothing. Pure, for render pins. */
export interface DeletionChoice {
	intro: string;
	traces: { title: string; body: string; disabled: boolean } | null;
}
export function deletionChoice(record: ChatRecordView): DeletionChoice {
	const removes = "This permanently removes the session — its messages, background jobs, and extraction records.";
	switch (record.status) {
		case "graph":
			return { intro: `${removes} Everything it added to the graph stays unless you check below. This cannot be undone.`, traces: { title: TRACES_COPY.title, body: TRACES_COPY.body, disabled: false } };
		case "none":
			return { intro: "This permanently removes the session — its messages and background jobs. This cannot be undone.", traces: null };
		case "plugin":
			return record.record.purge
				? { intro: `${removes} Everything it added to ${record.record.label} stays unless you check below. This cannot be undone.`,
					traces: { title: `Also remove its ${record.record.label} traces`, body: `${record.record.pluginName} removes what this session added to ${record.record.label}.`, disabled: false } }
				: { intro: `${removes} Everything it added to ${record.record.label} stays. This cannot be undone.`, traces: null };
		case "unavailable":
			return { intro: `${removes} Its record stays as it is. This cannot be undone.`,
				traces: { title: "Also remove its traces", body: "Unavailable while the plugin that owns this session's record is disabled or not installed.", disabled: true } };
	}
}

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
 *     (unchecked = preserve: the session record, its jobs, and its
 *     extraction bookkeeping die; the graph keeps every contribution.
 *     checked = purge: the session's ledger traces go too);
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
	record = { status: "graph" },
	onClose,
	onDeleted,
}: {
	/** The session up for deletion; null = closed. */
	chat: Pick<ChatListItem, "id" | "title"> | null;
	/** What the session extracts into, from the client kind catalog. */
	record?: ChatRecordView;
	onClose: () => void;
	/** Success path — the sidebar owns navigation + list patching. */
	onDeleted: (id: string, mode: ChatDeleteMode, graphRevision: number) => void;
}) {
	const t = useT();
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

	const choice = deletionChoice(record);
	const run = async () => {
		if (!chat || busy) return;
		const mode: ChatDeleteMode = traces && choice.traces && !choice.traces.disabled ? "purge" : "preserve";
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
				setFailure({ code: body.code ?? "error", error: body.error ?? t("deleteDialog.deleteFailedStatus", { status: res.status }) });
				setBusy(false);
				return;
			}
			onDeleted(chat.id, mode, body.graphRevision ?? 0);
		} catch {
			setFailure({ code: "network", error: t("deleteDialog.deleteFailedNetwork") });
			setBusy(false);
		}
	};

	if (!chat) return null;

	return <DeleteSessionBody
				chat={chat}
				choice={choice}
				traces={traces}
				busy={busy}
				failure={failure}
				onTraces={(next) => setTraces(next)}
				onClose={onClose}
				onRun={() => void run()}
				copy={sessionDeleteCopy(t)}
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
	copy = SESSION_DELETE_COPY,
	choice = { intro: copy.body, traces: copy.traces ? { ...copy.traces, disabled: false } : null },
}: {
	chat: Pick<ChatListItem, "id" | "title">;
	choice?: DeletionChoice;
	/** The traces checkbox — unchecked by default (preserve). */
	traces: boolean;
	busy: boolean;
	failure: { code: string; error: string } | null;
	onTraces: (next: boolean) => void;
	onClose: () => void;
	onRun: () => void;
	renderFrame?: (frame: ReactElement<{ children: ReactNode }>) => ReactNode;
	/** The wording; the folder Delete reuses this exact surface. Absent =
	 *  the session Delete's copy in the current locale. */
	copy?: DeleteDialogCopy;
}) {
	const t = useT();
	const effective = copy ?? sessionDeleteCopy(t);
	const frame = (
		<div
			role="dialog"
			aria-modal="true"
			aria-label={effective.label}
			data-testid={effective.testid}
			onClick={(e) => e.stopPropagation()}
			className="w-[32rem] max-w-[calc(100vw-2rem)] rounded-xl border bg-card p-5 shadow-xl"
		>
			<h2 className="text-sm font-semibold text-destructive">{effective.heading}</h2>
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
			<p className="mt-2 text-sm text-muted-foreground">{choice.intro}</p>
			{choice.traces && (
				<label
					data-testid={TRACES_COPY.testid}
					className={"mt-4 flex items-start gap-2.5 rounded-lg border border-border/60 px-4 py-3 " + (choice.traces.disabled ? "opacity-60" : "cursor-pointer")}
				>
					<input
						type="checkbox"
						data-testid={TRACES_COPY.checkbox}
						checked={traces && !choice.traces.disabled}
						onChange={(e) => onTraces(e.target.checked)}
						disabled={busy || choice.traces.disabled}
						className="mt-0.5 size-4 shrink-0 accent-primary"
					/>
					<span className="min-w-0">
						<span className="block text-sm text-foreground">{choice.traces.title}</span>
						<span className="mt-1 block text-xs text-muted-foreground">{choice.traces.body}</span>
					</span>
				</label>
			)}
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
						{t("deleteDialog.tryAgain")}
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
					{t("deleteDialog.cancel")}
				</button>
				<button
					type="button"
					data-testid="delete-confirm"
					onClick={onRun}
					disabled={busy}
					className="rounded-sm border border-destructive/50 bg-destructive/10 px-3 py-1.5 text-xs text-destructive transition-colors hover:bg-destructive/20 disabled:opacity-40"
				>
					{busy ? t("deleteDialog.deleting") : t("deleteDialog.delete")}
				</button>
			</div>
		</div>
	);
	return renderFrame ? renderFrame(frame) : frame;
}
/** The sidebar's folder Delete, on the session dialog's surface: the same
 *  unchecked traces box, the same retryable-failure line. */
export function DeleteFolderDialog({
	folder,
	onClose,
	onDeleted,
	onStale,
}: {
	folder: { id: string; name: string; copy: DeleteDialogCopy; scope: FolderDeletionScope } | null;
	onStale: (message: string) => void;
	onClose: () => void;
	onDeleted: (result: { deletedChatIds: string[]; graphRevision: number }) => void;
}) {
	const t = useT();
	const [traces, setTraces] = useState(false);
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<{ code: string; error: string } | null>(null);
	useEffect(() => {
		if (!folder) {
			setTraces(false);
			setBusy(false);
			setFailure(null);
		}
	}, [folder]);

	const run = async () => {
		if (!folder || busy) return;
		const mode: ChatDeleteMode = traces && folder.copy.traces ? "purge" : "preserve";
		setBusy(true);
		setFailure(null);
		try {
			const res = await fetch(`/api/graph/sources/folders/${encodeURIComponent(folder.id)}?mode=${mode}`, {
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(folder.scope),
			});
			const body = (await res.json()) as { error?: string; code?: string; graphRevision?: number; deletedChatIds?: string[] };
			if (body.code === "folder_scope_changed" || body.code === "not_found") {
				onStale(body.error ?? t("deleteDialog.folderChanged"));
				return;
			}
			if (!res.ok) {
				setFailure({ code: body.code ?? "error", error: body.error ?? t("deleteDialog.deleteFailedStatus", { status: res.status }) });
				setBusy(false);
				return;
			}
			onDeleted({ deletedChatIds: body.deletedChatIds ?? [], graphRevision: body.graphRevision ?? 0 });
		} catch {
			setFailure({ code: "network", error: t("deleteDialog.deleteFailedNetwork") });
			setBusy(false);
		}
	};

	if (!folder) return null;
	return <DeleteSessionBody
				chat={{ id: folder.id, title: folder.name }}
				copy={folder.copy}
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