"use client";

import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { HostDialog } from "@/components/host-dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { DEFAULT_PROJECT_ID } from "@/src/core";
import { useProject, type ProjectSummary } from "@/components/project-context";

/*
 * The two project dialogs behind the sidebar switcher: New project and
 * Project settings (rename, instructions, delete). HostDialog frames in the
 * delete-session dialog's shape. The bodies are pure (state in, markup out)
 * and the wrappers own state and requests, as in delete-session-dialog.tsx.
 *
 * Wording of the delete confirmation follows the plan: only an empty project
 * can go, and the confirmation names what goes with it (imported notes and
 * memory topics).
 */

// ── pure rules ──────────────────────────────────────────────────────────────

/** What deleting a project would touch (GET /api/projects/<id>). */
export interface ProjectDeletionPreview {
	sessionCount: number;
	importedNotes: number;
	memoryTopics: number;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Why Delete project is unavailable, or null when it is allowed. The
 *  preview is null until it has been read: nothing is known, so no delete. */
export function projectDeleteBlock(projectId: string, preview: ProjectDeletionPreview | null): string | null {
	if (projectId === DEFAULT_PROJECT_ID) return "The default project can’t be deleted.";
	if (!preview) return "Checking what this project contains…";
	if (preview.sessionCount > 0) {
		return `This project still has ${count(preview.sessionCount, "session", "sessions")}. Move them to another project or delete them first.`;
	}
	return null;
}

/** The confirmation's body: the imported notes and memory topics that go with the project. */
export function projectDeleteConfirmation(name: string, preview: Pick<ProjectDeletionPreview, "importedNotes" | "memoryTopics">): string {
	const goes = [
		preview.importedNotes > 0 ? count(preview.importedNotes, "imported notes file", "imported notes files") : null,
		preview.memoryTopics > 0 ? count(preview.memoryTopics, "memory topic", "memory topics") : null,
	].filter((part): part is string => part !== null);
	const what = goes.length === 0
		? "It has no imported notes or memory topics."
		: `Its ${goes.join(" and ")} (and the knowledge graph built from them) will be deleted with it.`;
	return `Delete “${name}”? ${what} This cannot be undone.`;
}

/** The POST /api/projects body for the New project form, or why it can't be sent. */
export function newProjectRequest(name: string, instructions: string): { ok: true; body: { name: string; instructions: string } } | { ok: false; error: string } {
	if (name.trim() === "") return { ok: false, error: "Give the project a name." };
	return { ok: true, body: { name: name.trim(), instructions } };
}

/** The PATCH body for the settings form: only what changed; null when nothing did. */
export function projectSettingsRequest(project: Pick<ProjectSummary, "name" | "instructions">, name: string, instructions: string): { ok: true; body: { name?: string; instructions?: string } | null } | { ok: false; error: string } {
	if (name.trim() === "") return { ok: false, error: "The name can’t be empty." };
	const body: { name?: string; instructions?: string } = {};
	if (name.trim() !== project.name) body.name = name.trim();
	if (instructions !== project.instructions) body.instructions = instructions;
	return { ok: true, body: Object.keys(body).length === 0 ? null : body };
}

async function failureOf(res: Response, fallback: string): Promise<string> {
	const body = (await res.json().catch(() => ({}))) as { error?: unknown };
	return typeof body.error === "string" ? body.error : `${fallback} (${res.status})`;
}

// ── shared frame ────────────────────────────────────────────────────────────

function framed(frame: ReactElement<{ children: ReactNode }>, onClose: () => void, busy: boolean, initialFocus?: React.RefObject<HTMLElement | null>) {
	return (
		<HostDialog open frame={frame} initialFocusRef={initialFocus}
			onClose={() => {
				if (busy) return "blocked";
				onClose();
				return "closed";
			}}
			backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80" }}>
			{frame.props.children}
		</HostDialog>
	);
}

const DIALOG_CLASS = "w-[32rem] max-w-[calc(100vw-2rem)] rounded-xl border bg-card p-5 shadow-xl";
const LABEL_CLASS = "mb-1 block text-xs text-muted-foreground";
const QUIET_BUTTON = "rounded-sm px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40";
const PRIMARY_BUTTON = "rounded-sm border border-border bg-accent px-3 py-1.5 text-xs text-foreground transition-colors hover:bg-accent/70 disabled:opacity-40";
const DANGER_BUTTON = "rounded-sm border border-destructive/50 bg-destructive/10 px-3 py-1.5 text-xs text-destructive transition-colors hover:bg-destructive/20 disabled:opacity-40";

// ── New project ─────────────────────────────────────────────────────────────

export function NewProjectBody({ name, instructions, busy, failure, onName, onInstructions, onCancel, onCreate, nameRef, renderFrame }: {
	name: string;
	instructions: string;
	busy: boolean;
	failure: string | null;
	onName: (next: string) => void;
	onInstructions: (next: string) => void;
	onCancel: () => void;
	onCreate: () => void;
	nameRef?: React.RefObject<HTMLInputElement | null>;
	renderFrame?: (frame: ReactElement<{ children: ReactNode }>) => ReactNode;
}) {
	const request = newProjectRequest(name, instructions);
	const frame = (
		<form role="dialog" aria-modal="true" aria-label="New project" data-testid="new-project-dialog" className={DIALOG_CLASS}
			onClick={(e) => e.stopPropagation()}
			onSubmit={(e) => { e.preventDefault(); if (request.ok && !busy) onCreate(); }}>
			<h2 className="text-sm font-semibold text-foreground">New project</h2>
			<p className="mt-1 text-xs text-muted-foreground">A project keeps its own sessions, knowledge graph and memory topics. Your Profile is shared by all projects.</p>
			<label className="mt-4 block">
				<span className={LABEL_CLASS}>Name</span>
				<Input ref={nameRef} data-testid="new-project-name" value={name} onChange={(e) => onName(e.target.value)} disabled={busy} className="h-8 text-sm" />
			</label>
			<label className="mt-3 block">
				<span className={LABEL_CLASS}>Instructions (optional)</span>
				<Textarea data-testid="new-project-instructions" value={instructions} onChange={(e) => onInstructions(e.target.value)} disabled={busy} rows={4}
					placeholder="For example: Analog electronics, textbook by Tong Shibai, 5th edition, graduate-exam level."
					className="min-h-24 text-sm" />
				<span className="mt-1 block text-xs text-muted-foreground">The teacher sees this in every session started in this project.</span>
			</label>
			{failure && <div role="alert" data-testid="new-project-failure" className="mt-3 rounded-sm border border-border/60 px-3 py-2 text-xs text-foreground">{failure}</div>}
			<div className="mt-4 flex justify-end gap-2">
				<button type="button" data-testid="new-project-cancel" onClick={onCancel} disabled={busy} className={QUIET_BUTTON}>Cancel</button>
				<button type="submit" data-testid="new-project-create" disabled={busy || !request.ok} className={PRIMARY_BUTTON}>{busy ? "Creating…" : "Create project"}</button>
			</div>
		</form>
	);
	return renderFrame ? renderFrame(frame) : frame;
}

export function NewProjectDialog({ open, onClose, onCreated }: {
	open: boolean;
	onClose: () => void;
	/** The created project's id — the switcher decides what happens next. */
	onCreated?: (id: string) => void;
}) {
	// Mounted only while open: every opening starts from a clean form.
	return open ? <NewProjectForm onClose={onClose} onCreated={onCreated} /> : null;
}

function NewProjectForm({ onClose, onCreated }: { onClose: () => void; onCreated?: (id: string) => void }) {
	const { refresh } = useProject();
	const [name, setName] = useState("");
	const [instructions, setInstructions] = useState("");
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<string | null>(null);
	const nameRef = useRef<HTMLInputElement>(null);
	const create = async () => {
		const request = newProjectRequest(name, instructions);
		if (!request.ok || busy) return;
		setBusy(true);
		setFailure(null);
		try {
			const res = await fetch("/api/projects", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request.body) });
			if (!res.ok) { setFailure(await failureOf(res, "Could not create the project")); setBusy(false); return; }
			const created = (await res.json().catch(() => ({}))) as { project?: { id?: unknown } };
			await refresh();
			if (typeof created.project?.id === "string") onCreated?.(created.project.id);
			onClose();
		} catch {
			setFailure("Could not create the project — network error.");
			setBusy(false);
		}
	};
	return (
		<NewProjectBody name={name} instructions={instructions} busy={busy} failure={failure}
			onName={setName} onInstructions={setInstructions} onCancel={onClose} onCreate={() => void create()} nameRef={nameRef}
			renderFrame={(frame) => framed(frame, onClose, busy, nameRef)} />
	);
}

// ── Project settings ────────────────────────────────────────────────────────

export type SettingsStep = "edit" | "confirm-delete";

export function ProjectSettingsBody({ project, step, name, instructions, preview, busy, failure, onName, onInstructions, onCancel, onSave, onAskDelete, onBack, onDelete, nameRef, renderFrame }: {
	project: ProjectSummary;
	step: SettingsStep;
	name: string;
	instructions: string;
	/** Null until read. */
	preview: ProjectDeletionPreview | null;
	busy: boolean;
	failure: string | null;
	onName: (next: string) => void;
	onInstructions: (next: string) => void;
	onCancel: () => void;
	onSave: () => void;
	onAskDelete: () => void;
	onBack: () => void;
	onDelete: () => void;
	nameRef?: React.RefObject<HTMLInputElement | null>;
	renderFrame?: (frame: ReactElement<{ children: ReactNode }>) => ReactNode;
}) {
	const change = projectSettingsRequest(project, name, instructions);
	const block = projectDeleteBlock(project.id, preview);
	const frame = step === "confirm-delete" && preview ? (
		<div role="dialog" aria-modal="true" aria-label="Delete project" data-testid="delete-project-dialog" className={DIALOG_CLASS} onClick={(e) => e.stopPropagation()}>
			<h2 className="text-sm font-semibold text-destructive">Delete project?</h2>
			<p data-testid="delete-project-copy" className="mt-2 text-sm text-muted-foreground">{projectDeleteConfirmation(project.name, preview)}</p>
			{failure && <div role="alert" data-testid="delete-project-failure" className="mt-3 rounded-sm border border-border/60 px-3 py-2 text-xs text-foreground">{failure}</div>}
			<div className="mt-4 flex justify-end gap-2">
				<button type="button" data-testid="delete-project-back" onClick={onBack} disabled={busy} className={QUIET_BUTTON}>Cancel</button>
				<button type="button" data-testid="delete-project-confirm" onClick={onDelete} disabled={busy} className={DANGER_BUTTON}>{busy ? "Deleting…" : "Delete project"}</button>
			</div>
		</div>
	) : (
		<form role="dialog" aria-modal="true" aria-label="Project settings" data-testid="project-settings-dialog" className={DIALOG_CLASS}
			onClick={(e) => e.stopPropagation()}
			onSubmit={(e) => { e.preventDefault(); if (change.ok && change.body && !busy) onSave(); }}>
			<h2 className="text-sm font-semibold text-foreground">Project settings</h2>
			<label className="mt-4 block">
				<span className={LABEL_CLASS}>Name</span>
				<Input ref={nameRef} data-testid="project-settings-name" value={name} onChange={(e) => onName(e.target.value)} disabled={busy} className="h-8 text-sm" />
			</label>
			<label className="mt-3 block">
				<span className={LABEL_CLASS}>Instructions</span>
				<Textarea data-testid="project-settings-instructions" value={instructions} onChange={(e) => onInstructions(e.target.value)} disabled={busy} rows={4} className="min-h-24 text-sm" />
				<span data-testid="project-settings-instructions-hint" className="mt-1 block text-xs text-muted-foreground">Changes apply to sessions started afterwards; existing sessions keep the instructions they began with.</span>
			</label>
			{!change.ok && <div role="alert" data-testid="project-settings-invalid" className="mt-3 text-xs text-error">{change.error}</div>}
			{failure && <div role="alert" data-testid="project-settings-failure" className="mt-3 rounded-sm border border-border/60 px-3 py-2 text-xs text-foreground">{failure}</div>}
			<div className="mt-4 flex items-start justify-between gap-3 border-t border-border/60 pt-4">
				<div className="min-w-0">
					<button type="button" data-testid="project-settings-delete" onClick={onAskDelete} disabled={busy || block !== null} className={DANGER_BUTTON}>Delete project</button>
					{block && <p data-testid="project-settings-delete-reason" className="mt-1.5 text-xs text-muted-foreground">{block}</p>}
				</div>
				<div className="flex shrink-0 gap-2">
					<button type="button" data-testid="project-settings-cancel" onClick={onCancel} disabled={busy} className={QUIET_BUTTON}>Cancel</button>
					<button type="submit" data-testid="project-settings-save" disabled={busy || !change.ok || change.body === null} className={PRIMARY_BUTTON}>{busy ? "Saving…" : "Save"}</button>
				</div>
			</div>
		</form>
	);
	return renderFrame ? renderFrame(frame) : frame;
}

export function ProjectSettingsDialog({ open, projectId, onClose }: {
	open: boolean;
	projectId: string;
	onClose: () => void;
}) {
	const { projects } = useProject();
	const project = projects.find((p) => p.id === projectId);
	// Mounted only while open: the form is seeded from the project as it is
	// at the opening, and a registry refresh under it does not overwrite edits.
	return open && project ? <ProjectSettingsForm key={projectId} project={project} onClose={onClose} /> : null;
}

function ProjectSettingsForm({ project, onClose }: { project: ProjectSummary; onClose: () => void }) {
	const { refresh } = useProject();
	const projectId = project.id;
	const [name, setName] = useState(project.name);
	const [instructions, setInstructions] = useState(project.instructions);
	const [step, setStep] = useState<SettingsStep>("edit");
	const [preview, setPreview] = useState<ProjectDeletionPreview | null>(null);
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<string | null>(null);
	const nameRef = useRef<HTMLInputElement>(null);

	// What deleting would touch: fresh on every opening (session counts move).
	useEffect(() => {
		const controller = new AbortController();
		fetch(`/api/projects/${encodeURIComponent(projectId)}`, { cache: "no-store", signal: controller.signal })
			.then((res) => (res.ok ? res.json() : null))
			.then((body: Partial<ProjectDeletionPreview> | null) => {
				if (!body || typeof body.sessionCount !== "number") return;
				setPreview({ sessionCount: body.sessionCount, importedNotes: body.importedNotes ?? 0, memoryTopics: body.memoryTopics ?? 0 });
			})
			.catch(() => {});
		return () => controller.abort();
	}, [projectId]);

	const save = async () => {
		const change = projectSettingsRequest(project, name, instructions);
		if (!change.ok || !change.body || busy) return;
		setBusy(true);
		setFailure(null);
		try {
			const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change.body) });
			if (!res.ok) { setFailure(await failureOf(res, "Could not save the project")); setBusy(false); return; }
			await refresh();
			onClose();
		} catch {
			setFailure("Could not save the project — network error.");
			setBusy(false);
		}
	};
	const remove = async () => {
		if (busy || projectDeleteBlock(projectId, preview) !== null) return;
		setBusy(true);
		setFailure(null);
		try {
			const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, { method: "DELETE" });
			if (!res.ok) { setFailure(await failureOf(res, "Could not delete the project")); setBusy(false); return; }
			await refresh();
			onClose();
		} catch {
			setFailure("Could not delete the project — network error.");
			setBusy(false);
		}
	};
	return (
		<ProjectSettingsBody project={project} step={step} name={name} instructions={instructions} preview={preview} busy={busy} failure={failure}
			onName={setName} onInstructions={setInstructions} onCancel={onClose} onSave={() => void save()}
			onAskDelete={() => { setFailure(null); setStep("confirm-delete"); }} onBack={() => { setFailure(null); setStep("edit"); }} onDelete={() => void remove()}
			nameRef={nameRef} renderFrame={(frame) => framed(frame, onClose, busy, nameRef)} />
	);
}
