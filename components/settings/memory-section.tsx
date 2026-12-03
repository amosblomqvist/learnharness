"use client";
/**
 * Settings → Memory: what the app has learned about the learner.
 *
 * The switches and budgets are an ordinary settings section (one PUT per
 * commit, composed over the stored section). The memory itself is separate
 * data (/api/memory), shown for one project: the shared Profile and that
 * project's topics, listed as rows; a topic's entries load when it is
 * opened. The capacity row measures the whole memory. The learner edits
 * entries directly, or tells the manager what to change in the box at the
 * bottom, which runs one instruction at a time and reports what it did.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUpIcon, ChevronRightIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import {
	MEMORY_CAPACITY_TOKENS_FLOOR,
	MEMORY_PROFILE_ID,
	MEMORY_UPDATE_CHUNK_TOKENS_FLOOR,
	resolveSettings,
	type MemoryEntry,
	type MemoryInstructionResult,
	type MemoryOp,
	type MemoryOpResult,
	type MemorySettings,
	type MemoryTopic,
	type MemoryTopicSummary,
	type MemoryView,
} from "@/src/core";
import { useNotifyHub } from "@/components/server-events";
import { timeAgo } from "@/components/sidebar";
import { formatTokens, formatUsd } from "@/components/usage-format";
import { CommitInput, SettingsGroup, SettingsRow, Toggle, type SettingsCommitResult } from "./controls.tsx";

const SOURCE_LABEL: Record<MemoryEntry["source"]["actor"], string> = {
	intake: "Intake",
	worker: "From a session",
	manager: "By instruction",
	user: "You",
};

const quietButton = "rounded-sm border border-border bg-background px-2 py-1 font-ui text-xs text-foreground transition-colors hover:border-muted-foreground/50 disabled:cursor-not-allowed disabled:opacity-40";
const textButton = "font-ui text-xs text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline disabled:cursor-not-allowed disabled:opacity-40";
const field = "w-full rounded-sm border border-border bg-background px-2 py-1.5 font-prose text-sm text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/50";

/** The first rejection's reason, or null when every operation applied. */
function rejectionOf(results: readonly MemoryOpResult[]): string | null {
	const rejected = results.find((result) => !result.ok);
	return rejected && !rejected.ok ? rejected.error : null;
}

export function MemorySection({
	memory,
	projectId,
	onSectionChange,
	onNavigate,
}: {
	memory: MemorySettings | undefined;
	/** The project whose topics are shown and edited (the Profile is shared). */
	projectId: string;
	onSectionChange: (next: MemorySettings) => SettingsCommitResult;
	/** Called when a link leaves Settings (the dialog closes itself). */
	onNavigate?: () => void;
}) {
	const resolved = resolveSettings(memory === undefined ? null : { version: 1, memory }).memory;
	const hub = useNotifyHub();
	const [view, setView] = useState<MemoryView | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [openId, setOpenId] = useState<string | null>(null);
	const [topic, setTopic] = useState<MemoryTopic | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [confirmClear, setConfirmClear] = useState(false);
	const [instruction, setInstruction] = useState("");
	const [running, setRunning] = useState(false);
	const [outcome, setOutcome] = useState<{ reply: string; changed: number; rejected: number } | { error: string } | null>(null);
	const openIdRef = useRef<string | null>(null);
	openIdRef.current = openId;
	const projectRef = useRef(projectId);
	projectRef.current = projectId;
	const query = `projectId=${encodeURIComponent(projectId)}`;

	const loadTopic = useCallback(async (id: string) => {
		const res = await fetch(`/api/memory/topics/${encodeURIComponent(id)}?${query}`).catch(() => null);
		if (openIdRef.current !== id) return; // closed or switched while loading
		if (!res?.ok) {
			// The topic is gone (deleted or merged elsewhere): fold the row.
			setOpenId(null);
			setTopic(null);
			return;
		}
		setTopic(((await res.json()) as { topic: MemoryTopic }).topic);
	}, [query]);

	const load = useCallback(async () => {
		const res = await fetch(`/api/memory?${query}`).catch(() => null);
		const body = (await res?.json().catch(() => null)) as (MemoryView & { error?: string }) | null;
		if (projectRef.current !== projectId) return; // the project changed while loading
		if (!res?.ok || !body) {
			setLoadError(body?.error ?? "Memory could not be loaded.");
			return;
		}
		setLoadError(null);
		setView(body);
		if (openIdRef.current) void loadTopic(openIdRef.current);
	}, [loadTopic, query, projectId]);

	// Another project shows other topics: fold whatever was open, and drop
	// what was said about the last one.
	useEffect(() => {
		setOpenId(null);
		openIdRef.current = null;
		setTopic(null);
		setConfirmClear(false);
		setActionError(null);
		setOutcome(null);
	}, [projectId]);
	useEffect(() => { void load(); }, [load]);
	// Other writers (an intake session, the background worker) announce
	// their changes; refetch rather than trust a stale list.
	useEffect(() => {
		if (!hub) return;
		const offChange = hub.subscribe("memory-changed", () => void load());
		const offResync = hub.onResync(() => void load());
		return () => { offChange(); offResync(); };
	}, [hub, load]);

	const toggleTopic = (id: string) => {
		setActionError(null);
		if (openId === id) { setOpenId(null); setTopic(null); return; }
		setOpenId(id);
		openIdRef.current = id;
		setTopic(null);
		void loadTopic(id);
	};

	/** Apply the learner's own edits; true when every operation applied. An
	 *  answer that lands after the section moved to another project is the
	 *  last project's: only the caller hears how it went. */
	const applyOps = async (operations: MemoryOp[]): Promise<boolean> => {
		const requested = projectId;
		setActionError(null);
		const res = await fetch("/api/memory/ops", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ operations, projectId: requested }),
		}).catch(() => null);
		const body = (await res?.json().catch(() => null)) as { results?: MemoryOpResult[]; memory?: MemoryView; error?: string } | null;
		const current = projectRef.current === requested;
		if (!res?.ok || !body?.results || !body.memory) {
			if (current) setActionError(body?.error ?? "The change could not be saved.");
			return false;
		}
		const rejection = rejectionOf(body.results);
		if (!current) return rejection === null;
		setView(body.memory);
		if (openIdRef.current) void loadTopic(openIdRef.current);
		if (rejection) setActionError(rejection);
		return rejection === null;
	};

	/** Delete the project's topics; the Profile stays. */
	const clearProjectTopics = async () => {
		const requested = projectId;
		setActionError(null);
		const res = await fetch("/api/memory", {
			method: "DELETE",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ projectId: requested }),
		}).catch(() => null);
		const body = (await res?.json().catch(() => null)) as (MemoryView & { error?: string }) | null;
		if (projectRef.current !== requested) return; // another project shows now
		setConfirmClear(false);
		if (!res?.ok || !body) { setActionError(body?.error ?? "The project's topics could not be cleared."); return; }
		setView(body);
		setOpenId(null);
		setTopic(null);
	};

	const instruct = async () => {
		const text = instruction.trim();
		if (!text || running) return;
		const requested = projectId;
		setRunning(true);
		setOutcome(null);
		const res = await fetch("/api/memory/instruct", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ instruction: text, projectId: requested }),
		}).catch(() => null);
		const body = (await res?.json().catch(() => null)) as (Partial<MemoryInstructionResult> & { error?: string; missing?: string[]; provider?: string }) | null;
		setRunning(false);
		// Another project shows now: the reply is about the last one's topics.
		if (projectRef.current !== requested) return;
		if (!res?.ok || !body || typeof body.reply !== "string") {
			// The model-readiness envelopes carry a machine code in `error`; say it plainly.
			const message = res?.status === 503
				? "The Strong model is not ready. Check Settings → Agent and Providers."
				: body?.error ?? "The instruction could not be run.";
			setOutcome({ error: message });
			return; // keep the text so it can be sent again
		}
		const results = body.results ?? [];
		setOutcome({ reply: body.reply, changed: results.filter((r) => r.ok).length, rejected: results.filter((r) => !r.ok).length });
		setInstruction("");
		void load();
	};

	const [profile, ...topics] = view?.topics ?? [];
	const used = view?.tokens ?? 0;
	const isEmpty = view !== null && view.entryCount === 0 && topics.length === 0;

	return (
		<>
			<SettingsRow label="Memory" hint="Off = sessions start without it" testid="memory-row-enabled">
				<Toggle
					checked={memory?.enabled ?? true}
					label="memory enabled"
					onChange={(on) => onSectionChange({ ...memory, enabled: on })}
				/>
			</SettingsRow>
			<SettingsRow
				label="Keep it updated"
				hint="After sessions, a background agent records what it learned"
				testid="memory-row-auto-update"
				dimmed={!resolved.enabled}
			>
				<Toggle
					checked={memory?.autoUpdate ?? true}
					disabled={!resolved.enabled}
					label="memory auto update"
					onChange={(on) => onSectionChange({ ...memory, autoUpdate: on })}
				/>
			</SettingsRow>
			<SettingsRow
				label="Update chunk budget"
				hint={`${resolved.updateChunkTokens} tok of new session text per update`}
				testid="memory-row-chunk-tokens"
				dimmed={!resolved.enabled || !resolved.autoUpdate}
			>
				<CommitInput
					type="number"
					value={String(memory?.updateChunkTokens ?? "")}
					placeholder={String(resolved.updateChunkTokens)}
					ariaLabel="memory update chunk budget"
					testid="input-memory-chunk-tokens"
					onCommit={(v) => {
						if (v === "") return onSectionChange({ ...memory, updateChunkTokens: undefined });
						const n = Number(v);
						if (!Number.isFinite(n) || n <= 0) return false;
						return onSectionChange({ ...memory, updateChunkTokens: Math.max(MEMORY_UPDATE_CHUNK_TOKENS_FLOOR, Math.round(n)) });
					}}
				/>
			</SettingsRow>
			<SettingsRow
				label="Capacity"
				hint={view ? `${formatTokens(used)} of ${formatTokens(resolved.capacityTokens)} tok used` : `${formatTokens(resolved.capacityTokens)} tok`}
				testid="memory-row-capacity"
			>
				<CommitInput
					type="number"
					value={String(memory?.capacityTokens ?? "")}
					placeholder={String(resolved.capacityTokens)}
					ariaLabel="memory capacity"
					testid="input-memory-capacity"
					onCommit={(v) => {
						if (v === "") return onSectionChange({ ...memory, capacityTokens: undefined });
						const n = Number(v);
						if (!Number.isFinite(n) || n <= 0) return false;
						return onSectionChange({ ...memory, capacityTokens: Math.max(MEMORY_CAPACITY_TOKENS_FLOOR, Math.round(n)) });
					}}
				/>
			</SettingsRow>

			{loadError && <p role="alert" data-testid="memory-load-error" className="text-xs text-error">{loadError}</p>}
			{actionError && <p role="alert" data-testid="memory-action-error" className="text-xs text-error">{actionError}</p>}

			{view && (
				<>
					<SettingsGroup label="You" testid="memory-group-you">
						{profile && (
							<TopicRow
								summary={profile}
								open={openId === profile.id}
								topic={openId === profile.id ? topic : null}
								onToggle={() => toggleTopic(profile.id)}
								onOps={applyOps}
								onNavigate={onNavigate}
							/>
						)}
					</SettingsGroup>
					<SettingsGroup label="Topics" testid="memory-group-topics">
						{topics.length === 0 && (
							<p data-testid="memory-topics-empty" className="text-xs text-muted-foreground">
								{isEmpty ? "Nothing yet. Run an intake to get started, or add entries to your profile." : "No topics yet."}
							</p>
						)}
						{topics.map((summary) => (
							<TopicRow
								key={summary.id}
								summary={summary}
								open={openId === summary.id}
								topic={openId === summary.id ? topic : null}
								onToggle={() => toggleTopic(summary.id)}
								onOps={applyOps}
								onNavigate={onNavigate}
							/>
						))}
						<NewTopicForm onOps={applyOps} />
					</SettingsGroup>

					<div className="mt-5 flex flex-wrap items-center gap-3 border-t border-border/60 pt-4">
						<Link
							href="/chat/new?mode=intake"
							data-testid="memory-run-intake"
							onClick={onNavigate}
							className={quietButton}
						>
							{isEmpty ? "Run intake" : "Run intake again"}
						</Link>
						{confirmClear ? (
							<span className="flex items-center gap-2 text-xs text-muted-foreground" data-testid="memory-clear-confirm">
								Delete every topic in this project? The Profile stays.
								<button type="button" data-testid="memory-clear-yes" className={cn(quietButton, "text-error")} onClick={() => void clearProjectTopics()}>Delete topics</button>
								<button type="button" data-testid="memory-clear-no" className={textButton} onClick={() => setConfirmClear(false)}>Cancel</button>
							</span>
						) : (
							<button type="button" data-testid="memory-clear" className={textButton} disabled={topics.length === 0} onClick={() => setConfirmClear(true)}>
								Clear project topics
							</button>
						)}
						{view.spend.runs > 0 && (
							<span data-testid="memory-spend" className="ml-auto text-xs text-muted-foreground">
								Memory agents: {formatUsd(view.spend.dollars)} over {view.spend.runs} run{view.spend.runs === 1 ? "" : "s"}
								{view.spend.unpricedRuns > 0 ? ` (${view.spend.unpricedRuns} unpriced)` : ""}
							</span>
						)}
					</div>

					<div className="mt-4">
						{outcome && (
							"error" in outcome ? (
								<p role="alert" data-testid="memory-instruct-error" className="mb-2 text-xs text-error">{outcome.error}</p>
							) : (
								<p data-testid="memory-instruct-reply" className="mb-2 font-prose text-sm text-foreground">
									{outcome.reply || "Done."}
									<span className="ml-2 text-xs text-muted-foreground">
										{outcome.changed} change{outcome.changed === 1 ? "" : "s"}
										{outcome.rejected > 0 ? ` · ${outcome.rejected} rejected` : ""}
									</span>
								</p>
							)
						)}
						<form
							data-testid="memory-instruct-form"
							className="flex items-end gap-1.5 rounded-xl border border-border bg-card p-1.5"
							onSubmit={(e) => { e.preventDefault(); void instruct(); }}
						>
							<textarea
								value={instruction}
								onChange={(e) => setInstruction(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void instruct(); }
								}}
								rows={1}
								maxLength={2000}
								disabled={running}
								placeholder={running ? "Working…" : "Tell the agent what to change"}
								aria-label="Memory instruction"
								data-testid="memory-instruct-input"
								className="field-sizing-content max-h-32 min-h-8 flex-1 resize-none bg-transparent px-2 py-1.5 font-prose text-sm text-foreground outline-none placeholder:text-muted-foreground"
							/>
							<button
								type="submit"
								aria-label="Send instruction"
								data-testid="memory-instruct-send"
								disabled={running || !instruction.trim()}
								className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
							>
								<ArrowUpIcon aria-hidden="true" className="size-4" />
							</button>
						</form>
					</div>
				</>
			)}
		</>
	);
}

/** Create a topic by hand: a name and the one-line description tutors choose by. */
function NewTopicForm({ onOps }: { onOps: (operations: MemoryOp[]) => Promise<boolean> }) {
	const [open, setOpen] = useState(false);
	const [name, setName] = useState("");
	const [description, setDescription] = useState("");
	const [busy, setBusy] = useState(false);
	if (!open) {
		return (
			<button type="button" data-testid="memory-topic-new" className={cn(textButton, "self-start")} onClick={() => setOpen(true)}>
				New topic
			</button>
		);
	}
	return (
		<form
			data-testid="memory-topic-new-form"
			className="flex flex-wrap items-center gap-2"
			onSubmit={(e) => {
				e.preventDefault();
				if (busy || !name.trim() || !description.trim()) return;
				setBusy(true);
				void onOps([{ op: "create_topic", name: name.trim(), description: description.trim() }]).then((ok) => {
					setBusy(false);
					if (ok) { setName(""); setDescription(""); setOpen(false); }
				});
			}}
		>
			<input
				type="text"
				value={name}
				onChange={(e) => setName(e.target.value)}
				placeholder="Topic name"
				aria-label="New topic name"
				data-testid="memory-topic-new-name"
				className={cn(field, "w-44 flex-none")}
			/>
			<input
				type="text"
				value={description}
				onChange={(e) => setDescription(e.target.value)}
				placeholder="One line: what is in it"
				aria-label="New topic description"
				data-testid="memory-topic-new-description"
				className={cn(field, "min-w-40 flex-1")}
			/>
			<button type="submit" data-testid="memory-topic-new-save" className={quietButton} disabled={busy || !name.trim() || !description.trim()}>Add</button>
			<button type="button" className={textButton} onClick={() => setOpen(false)}>Cancel</button>
		</form>
	);
}

/** One topic: a row (name, description, updated), and its entries when open. */
function TopicRow({
	summary,
	open,
	topic,
	onToggle,
	onOps,
	onNavigate,
}: {
	summary: MemoryTopicSummary;
	open: boolean;
	/** The loaded entries while open; null while they load. */
	topic: MemoryTopic | null;
	onToggle: () => void;
	onOps: (operations: MemoryOp[]) => Promise<boolean>;
	onNavigate?: () => void;
}) {
	const isProfile = summary.id === MEMORY_PROFILE_ID;
	const [editing, setEditing] = useState<string | null>(null);
	const [draft, setDraft] = useState("");
	const [adding, setAdding] = useState("");
	const [busy, setBusy] = useState(false);
	const [confirmDelete, setConfirmDelete] = useState(false);

	const run = async (operations: MemoryOp[], onDone?: () => void) => {
		if (busy) return;
		setBusy(true);
		const ok = await onOps(operations);
		setBusy(false);
		if (ok) onDone?.();
	};

	return (
		<div data-testid={`memory-topic-${summary.id}`} className="rounded-sm">
			<button
				type="button"
				data-testid={`memory-topic-toggle-${summary.id}`}
				aria-expanded={open}
				onClick={onToggle}
				className="flex w-full cursor-pointer items-center gap-3 rounded-sm px-1 py-1.5 text-left transition-colors hover:bg-accent/60"
			>
				<ChevronRightIcon aria-hidden="true" className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
				<span className="w-44 shrink-0 truncate font-prose text-sm text-foreground">{summary.name}</span>
				<span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
					{summary.description}
					{summary.entryCount > 0 ? ` · ${summary.entryCount}` : ""}
				</span>
				<span className="shrink-0 text-xs text-muted-foreground/70">Updated {timeAgo(summary.updatedAt)}</span>
			</button>
			{open && (
				<div data-testid={`memory-topic-body-${summary.id}`} className="mb-2 ml-6 mt-1 flex flex-col gap-2 border-l border-border/60 pl-3">
					{topic === null ? (
						<p className="text-xs text-muted-foreground">Loading…</p>
					) : (
						<>
							{topic.entries.length === 0 && <p className="text-xs text-muted-foreground">No entries.</p>}
							{topic.entries.map((entry) => (
								<div key={entry.id} data-testid={`memory-entry-${entry.id}`} className="flex flex-col gap-1">
									{editing === entry.id ? (
										<>
											<textarea
												value={draft}
												onChange={(e) => setDraft(e.target.value)}
												rows={2}
												aria-label="Entry text"
												data-testid="memory-entry-edit"
												className={cn(field, "field-sizing-content resize-none")}
											/>
											<span className="flex items-center gap-3">
												<button
													type="button"
													data-testid="memory-entry-save"
													className={quietButton}
													disabled={busy || !draft.trim() || draft.trim() === entry.text}
													onClick={() => void run([{ op: "update_entry", entry: entry.id, text: draft.trim() }], () => setEditing(null))}
												>
													Save
												</button>
												<button type="button" className={textButton} onClick={() => setEditing(null)}>Cancel</button>
											</span>
										</>
									) : (
										<>
											<p className="font-prose text-sm text-foreground select-text">{entry.text}</p>
											<span className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground/80">
												<span>
													{entry.userEdited && entry.source.actor !== "user" ? "Edited by you" : SOURCE_LABEL[entry.source.actor]}
													{" · "}
													{timeAgo(entry.updatedAt)}
												</span>
												{entry.source.chatId && (
													<Link href={`/chat/${entry.source.chatId}`} data-testid="memory-entry-session" onClick={onNavigate} className={textButton}>Session</Link>
												)}
												<button
													type="button"
													data-testid="memory-entry-edit-open"
													className={textButton}
													onClick={() => { setEditing(entry.id); setDraft(entry.text); }}
												>
													Edit
												</button>
												<button
													type="button"
													data-testid="memory-entry-delete"
													className={textButton}
													disabled={busy}
													onClick={() => void run([{ op: "delete_entry", entry: entry.id }])}
												>
													Delete
												</button>
											</span>
										</>
									)}
								</div>
							))}
							<form
								className="flex items-center gap-2"
								onSubmit={(e) => {
									e.preventDefault();
									if (adding.trim()) void run([{ op: "add_entry", topic: summary.id, text: adding.trim() }], () => setAdding(""));
								}}
							>
								<input
									type="text"
									value={adding}
									onChange={(e) => setAdding(e.target.value)}
									placeholder="Add an entry"
									aria-label={`Add an entry to ${summary.name}`}
									data-testid={`memory-entry-add-${summary.id}`}
									className={field}
								/>
								<button type="submit" data-testid={`memory-entry-add-save-${summary.id}`} className={quietButton} disabled={busy || !adding.trim()}>Add</button>
							</form>
							{!isProfile && (
								confirmDelete ? (
									<span className="flex items-center gap-2 text-xs text-muted-foreground">
										Delete this topic and its entries?
										<button
											type="button"
											data-testid="memory-topic-delete-yes"
											className={cn(quietButton, "text-error")}
											disabled={busy}
											onClick={() => void run([{ op: "delete_topic", topic: summary.id }])}
										>
											Delete topic
										</button>
										<button type="button" className={textButton} onClick={() => setConfirmDelete(false)}>Cancel</button>
									</span>
								) : (
									<button type="button" data-testid="memory-topic-delete" className={cn(textButton, "self-start")} onClick={() => setConfirmDelete(true)}>
										Delete topic
									</button>
								)
							)}
						</>
					)}
				</div>
			)}
		</div>
	);
}
