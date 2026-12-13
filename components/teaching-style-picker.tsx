"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
	BookOpen, Brain, Calculator, Code, FlaskConical, GraduationCap, Lightbulb, MoreHorizontal, Network, Plus, Puzzle, Target,
	type LucideIcon,
} from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { MenuShell } from "@/components/menu-shell";
import { overflowXRef } from "@/components/overflow-x-ref";
import { useInteractionLayers } from "@/components/interaction-layers";
import { ThinSelect } from "@/components/settings/controls";
import { cn } from "@/lib/utils";
import { TEACHING_STYLE_ICONS, validateTeachingStyleInput, type TeachingStyleIcon } from "@/src/core";

export interface TeachingStyleCard {
	id: string;
	name: string;
	description: string;
	icon: TeachingStyleIcon;
	builtin: boolean;
}

interface TeachingStyleDetail extends TeachingStyleCard {
	base: boolean;
	body: string;
}

const DEFAULT_STYLE_ID = "socratic";

export const STYLE_GONE_MESSAGE = "That teaching style no longer exists. Switched to an available style.";

const ICONS: Record<TeachingStyleIcon, LucideIcon> = {
	BookOpen, Brain, Calculator, Code, FlaskConical, GraduationCap, Lightbulb, Network, Puzzle, Target,
};

async function readError(res: Response, fallback: string): Promise<string> {
	try {
		const data = await res.json() as { error?: unknown };
		if (typeof data.error === "string" && data.error) return data.error;
	} catch { /* fall through */ }
	return fallback;
}

function fallbackStyleId(list: TeachingStyleCard[]): string | undefined {
	return list.some((s) => s.id === DEFAULT_STYLE_ID) ? DEFAULT_STYLE_ID : list[0]?.id;
}

/** The teaching-style list + the learner's selection. `styleId` stays
 *  undefined until the list loads (the server then applies its own default);
 *  a stale or unknown selection always resolves to the default style (or first
 *  available style if Socratic was deleted). */
export function useTeachingStyles(enabled: boolean) {
	const [styles, setStyles] = useState<TeachingStyleCard[]>([]);
	const [hiddenBuiltins, setHiddenBuiltins] = useState<TeachingStyleCard[]>([]);
	const [loaded, setLoaded] = useState(false);
	const [selected, setSelected] = useState<string | null>(null);
	const loadedRef = useRef(false);

	const reload = useCallback(async (): Promise<TeachingStyleCard[]> => {
		try {
			const res = await fetch("/api/styles");
			if (!res.ok) return [];
			const data = await res.json() as { styles?: TeachingStyleCard[]; hiddenBuiltins?: TeachingStyleCard[] };
			const list = Array.isArray(data.styles) ? data.styles : [];
			setStyles(list);
			setHiddenBuiltins(Array.isArray(data.hiddenBuiltins) ? data.hiddenBuiltins : []);
			setLoaded(true);
			return list;
		} catch {
			return [];
		}
	}, []);

	useEffect(() => {
		if (!enabled || loadedRef.current) return;
		loadedRef.current = true;
		let cancelled = false;
		void (async () => {
			const [list, last] = await Promise.all([
				reload(),
				fetch("/api/settings").then((r) => (r.ok ? r.json() : null)).then(
					(d: { settings?: { teaching?: { lastStyleId?: string } } } | null) => d?.settings?.teaching?.lastStyleId,
				).catch(() => undefined),
			]);
			if (cancelled) return;
			setSelected((current) => current ?? (last && list.some((s) => s.id === last) ? last : fallbackStyleId(list) ?? null));
		})();
		return () => { cancelled = true; };
	}, [enabled, reload]);

	const effective = styles.length === 0 ? undefined
		: styles.some((s) => s.id === selected) ? selected! : fallbackStyleId(styles);

	return { styles, hiddenBuiltins, loaded, styleId: effective, select: setSelected, reload };
}

type EditorState = { mode: "create" | "edit" | "duplicate"; sourceId?: string };

/** The Teach-mode style cards: a radio group of styles plus a "New style" card. */
export function TeachingStylePicker({ styles, hiddenBuiltins = [], loaded = true, selectedId, onSelect, reload }: {
	styles: TeachingStyleCard[];
	hiddenBuiltins?: TeachingStyleCard[];
	loaded?: boolean;
	selectedId: string | undefined;
	onSelect: (id: string) => void;
	reload: () => Promise<TeachingStyleCard[]>;
}) {
	const [editor, setEditor] = useState<EditorState | null>(null);
	const [deleting, setDeleting] = useState<TeachingStyleCard | null>(null);
	const groupRef = useRef<HTMLDivElement>(null);
	if (!loaded && styles.length === 0) return null;

	const move = (event: KeyboardEvent<HTMLDivElement>) => {
		const keys = ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End"];
		if (!keys.includes(event.key) || !(event.target instanceof HTMLElement) || event.target.getAttribute("role") !== "radio") return;
		event.preventDefault();
		const index = styles.findIndex((s) => s.id === selectedId);
		const last = styles.length - 1;
		const next = event.key === "Home" ? 0 : event.key === "End" ? last
			: event.key === "ArrowRight" || event.key === "ArrowDown" ? (index + 1) % styles.length : (index - 1 + styles.length) % styles.length;
		onSelect(styles[next]!.id);
		groupRef.current?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
	};

	return (
		<div ref={overflowXRef} data-testid="teaching-style-picker" className="lh-fade-x -mx-1 -mt-1 mb-2 flex gap-2 overflow-x-auto p-1">
			{styles.length > 0 && (
				<div ref={groupRef} role="radiogroup" aria-label="Teaching style" onKeyDown={move} className="flex gap-2">
					{styles.map((style) => (
						<StyleCard
							key={style.id}
							style={style}
							selected={style.id === selectedId}
							onSelect={() => onSelect(style.id)}
							onEdit={() => setEditor({ mode: "edit", sourceId: style.id })}
							onDuplicate={() => setEditor({ mode: "duplicate", sourceId: style.id })}
							onDelete={() => setDeleting(style)}
						/>
					))}
				</div>
			)}
			<button
				type="button"
				data-testid="teaching-style-new"
				data-glass="control"
				onClick={() => setEditor({ mode: "create" })}
				className="flex h-10 min-w-36 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-dashed border-border lh-surface-subtle font-ui text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-foreground/40 focus-visible:outline-none"
			>
				<Plus aria-hidden="true" className="size-4" />New style
			</button>
			{editor && (
				<StyleEditorDialog
					key={`${editor.mode}:${editor.sourceId ?? ""}`}
					editor={editor}
					styles={[...styles, ...hiddenBuiltins]}
					onClose={() => setEditor(null)}
					onSaved={async (saved) => {
						await reload();
						if (editor.mode !== "edit") onSelect(saved.id);
						setEditor(null);
					}}
				/>
			)}
			{deleting && (
				<DeleteStyleDialog
					style={deleting}
					onClose={() => setDeleting(null)}
					onDeleted={async () => {
						const id = deleting.id;
						const next = await reload();
						if (selectedId === id) {
							const fallback = fallbackStyleId(next);
							if (fallback) onSelect(fallback);
						}
						setDeleting(null);
					}}
				/>
			)}
		</div>
	);
}

function StyleCard({ style, selected, onSelect, onEdit, onDuplicate, onDelete }: {
	style: TeachingStyleCard;
	selected: boolean;
	onSelect: () => void;
	onEdit: () => void;
	onDuplicate: () => void;
	onDelete: () => void;
}) {
	const Icon = ICONS[style.icon] ?? BookOpen;
	const [menuOpen, setMenuOpen] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const interactions = useInteractionLayers();
	const menuTestid = `teaching-style-menu-${style.id}`;

	useEffect(() => {
		if (!menuOpen) return;
		const onPointerDown = (event: PointerEvent) => {
			const popup = interactions.getTopLayer();
			if (popup?.kind !== "popup" || popup.anchorRef?.current !== triggerRef.current || !interactions.isElementEligible(popup.rootRef.current)) return;
			const target = event.target;
			if (target instanceof Element && target.closest(`[data-testid="${menuTestid}"]`)) return;
			if (!(target instanceof Node) || !triggerRef.current?.contains(target)) setMenuOpen(false);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [menuOpen, interactions, menuTestid]);

	const item = "flex w-full cursor-pointer items-center rounded-lg px-2.5 py-1.5 text-left text-xs text-card-foreground transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none";
	const act = (fn: () => void) => () => { setMenuOpen(false); fn(); };

	return (
		<div className="relative min-w-36 shrink-0">
			<button
				type="button"
				role="radio"
				aria-checked={selected}
				tabIndex={selected ? 0 : -1}
				data-testid={`teaching-style-${style.id}`}
				data-glass="control"
				title={style.description}
				onClick={onSelect}
				className={cn(
					"flex h-10 w-full cursor-pointer flex-col justify-center rounded-xl border bg-card pr-8 pl-3 text-left transition-[background-color,border-color,box-shadow] duration-(--lh-duration) ease-out motion-reduce:transition-none focus-visible:ring-1 focus-visible:ring-foreground/40 focus-visible:outline-none",
					selected ? "border-primary bg-accent" : "border-border hover:bg-accent/60",
				)}
			>
				<span className="flex items-center gap-1.5 font-ui text-xs font-medium text-foreground">
					<Icon aria-hidden="true" className={cn("size-4 shrink-0", selected ? "text-primary" : "text-muted-foreground")} />
					<span className="truncate">{style.name}</span>
				</span>
			</button>
			<button
				ref={triggerRef}
				type="button"
				aria-label={`Actions for ${style.name}`}
				aria-haspopup="menu"
				aria-expanded={menuOpen}
				data-testid={`teaching-style-actions-${style.id}`}
				onClick={() => setMenuOpen((open) => !open)}
				className="absolute top-2 right-1.5 flex size-6 cursor-pointer after:absolute after:-inset-2.5 after:content-[''] items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-1 focus-visible:ring-foreground/40 focus-visible:outline-none"
			>
				<MoreHorizontal aria-hidden="true" className="size-4" />
			</button>
			{menuOpen && (
				<MenuShell
					anchorRef={triggerRef}
					testid={menuTestid}
					preferredSide="up"
					align="right"
					menuClass="flex w-36 flex-col rounded-xl border border-border lh-surface-raised p-1 shadow-md"
					onClose={(reason) => { setMenuOpen(false); if (reason === "escape") triggerRef.current?.focus(); return "closed"; }}
				>
					<button type="button" role="menuitem" data-testid="teaching-style-edit" className={item} onClick={act(onEdit)}>Edit</button>
					<button type="button" role="menuitem" data-testid="teaching-style-duplicate" className={item} onClick={act(onDuplicate)}>Duplicate</button>
					<button type="button" role="menuitem" data-testid="teaching-style-delete" className={cn(item, "text-destructive")} onClick={act(onDelete)}>Delete</button>
				</MenuShell>
			)}
		</div>
	);
}

function DeleteStyleDialog({ style, onClose, onDeleted }: {
	style: TeachingStyleCard;
	onClose: () => void;
	onDeleted: () => void | Promise<void>;
}) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const run = async () => {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			const res = await fetch(`/api/styles/${encodeURIComponent(style.id)}`, { method: "DELETE" });
			if (!res.ok) {
				setError(await readError(res, `Delete failed (${res.status})`));
				setBusy(false);
				return;
			}
			await onDeleted();
		} catch {
			setError("Delete failed — network error. Try again.");
			setBusy(false);
		}
	};
	return (
		<HostDialog
			open
			aria-label="Delete style"
			onClose={() => { if (busy) return "blocked"; onClose(); return "closed"; }}
			backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center lh-scrim" }}
			frame={<div data-testid="teaching-style-delete-dialog" onClick={(e) => e.stopPropagation()} className="w-[28rem] max-w-[calc(100vw-2rem)] rounded-xl border lh-surface-raised p-5 shadow-md" />}
		>
			<h2 className="text-sm font-medium text-destructive">Delete style?</h2>
			<p className="mt-1.5 font-ui text-sm font-medium text-foreground">{style.name}</p>
			<p className="mt-2 text-sm text-muted-foreground">Existing sessions keep the style they started with. This cannot be undone.</p>
			{error && <p role="alert" data-testid="teaching-style-error" className="mt-3 text-xs text-destructive">{error}</p>}
			<div className="mt-4 flex justify-end gap-2">
				<button type="button" onClick={onClose} disabled={busy} className="cursor-pointer rounded-sm px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40">Cancel</button>
				<button type="button" data-testid="teaching-style-delete-confirm" onClick={() => void run()} disabled={busy} className="cursor-pointer rounded-sm border border-destructive/50 bg-destructive/10 px-3 py-1.5 text-xs text-destructive transition-colors hover:bg-destructive/20 disabled:opacity-40">
					{busy ? "Deleting…" : "Delete"}
				</button>
			</div>
		</HostDialog>
	);
}

const fieldClass = "w-full rounded-md border border-border bg-background px-3 py-2 font-ui text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-foreground/40 disabled:opacity-50";

function ConfirmDialog({ label, title, message, confirmLabel, cancelLabel, onConfirm, onCancel }: {
	label: string;
	title: string;
	message: string;
	confirmLabel: string;
	cancelLabel: string;
	onConfirm: () => void;
	onCancel: () => void;
}) {
	return (
		<HostDialog
			open
			aria-label={label}
			onClose={() => { onCancel(); return "closed"; }}
			backdropProps={{ className: "fixed inset-0 z-[60] flex items-center justify-center lh-scrim" }}
			frame={<div data-testid="teaching-style-confirm-dialog" onClick={(e) => e.stopPropagation()} className="w-[28rem] max-w-[calc(100vw-2rem)] rounded-xl border lh-surface-raised p-5 shadow-md" />}
		>
			<h2 className="text-sm font-medium text-foreground">{title}</h2>
			<p className="mt-2 text-sm text-muted-foreground">{message}</p>
			<div className="mt-4 flex justify-end gap-2">
				<button type="button" data-testid="teaching-style-confirm-cancel" onClick={onCancel} className="cursor-pointer rounded-sm px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground">{cancelLabel}</button>
				<button type="button" data-testid="teaching-style-confirm-accept" onClick={onConfirm} className="cursor-pointer rounded-sm border border-destructive/50 bg-destructive/10 px-3 py-1.5 text-xs text-destructive transition-colors hover:bg-destructive/20">{confirmLabel}</button>
			</div>
		</HostDialog>
	);
}

type EditorSnapshot = { name: string; description: string; icon: TeachingStyleIcon; base: boolean; body: string };
const EMPTY_SNAPSHOT: EditorSnapshot = { name: "", description: "", icon: "BookOpen", base: true, body: "" };

function StyleEditorDialog({ editor, styles, onClose, onSaved }: {
	editor: EditorState;
	styles: TeachingStyleCard[];
	onClose: () => void;
	onSaved: (saved: TeachingStyleCard) => void | Promise<void>;
}) {
	const [loading, setLoading] = useState(editor.mode !== "create");
	const [name, setName] = useState("");
	const [description, setDescription] = useState("");
	const [icon, setIcon] = useState<TeachingStyleIcon>("BookOpen");
	const [base, setBase] = useState(true);
	const [body, setBody] = useState("");
	const [startFrom, setStartFrom] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [initial, setInitial] = useState<EditorSnapshot>(EMPTY_SNAPSHOT);
	const [baselineBody, setBaselineBody] = useState("");
	const [confirm, setConfirm] = useState<{ kind: "discard" } | { kind: "replace"; id: string } | null>(null);
	const dirty = !loading && (name !== initial.name || description !== initial.description || icon !== initial.icon || base !== initial.base || body !== initial.body);

	useEffect(() => {
		if (editor.mode === "create" || !editor.sourceId) return;
		let cancelled = false;
		void (async () => {
			try {
				const res = await fetch(`/api/styles/${encodeURIComponent(editor.sourceId!)}`);
				if (!res.ok) throw new Error(await readError(res, `Could not load the style (${res.status})`));
				const detail = await res.json() as TeachingStyleDetail;
				if (cancelled) return;
				setName(editor.mode === "duplicate" ? `${detail.name.slice(0, 95)} copy` : detail.name);
				setDescription(detail.description);
				setIcon(detail.icon);
				setBase(detail.base);
				setBody(detail.body);
				setLoading(false);
			} catch (err) {
				if (cancelled) return;
				setError(err instanceof Error ? err.message : "Could not load the style.");
			}
		})();
		return () => { cancelled = true; };
	}, [editor.mode, editor.sourceId]);

	const requestStartFrom = (id: string) => {
		if (id && body !== "" && body !== baselineBody) {
			setConfirm({ kind: "replace", id });
			return;
		}
		void chooseStartFrom(id);
	};

	const requestClose = () => {
		if (busy) return "blocked" as const;
		if (dirty) {
			setConfirm({ kind: "discard" });
			return "blocked" as const;
		}
		onClose();
		return "closed" as const;
	};

	const chooseStartFrom = async (id: string) => {
		setStartFrom(id);
		if (!id) return;
		setError(null);
		try {
			const res = await fetch(`/api/styles/${encodeURIComponent(id)}`);
			if (!res.ok) throw new Error(await readError(res, `Could not load the style (${res.status})`));
			const detail = await res.json() as TeachingStyleDetail;
			setBody(detail.body);
			setBaselineBody(detail.body);
			setBase(detail.base);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not load the style.");
		}
	};

	const save = async () => {
		if (busy || loading) return;
		const payload = { name, description, icon, base, body };
		const checked = validateTeachingStyleInput(payload);
		if (!checked.ok) {
			setError(checked.error);
			return;
		}
		setBusy(true);
		setError(null);
		try {
			const editing = editor.mode === "edit";
			const res = await fetch(editing ? `/api/styles/${encodeURIComponent(editor.sourceId!)}` : "/api/styles", {
				method: editing ? "PUT" : "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(payload),
			});
			if (!res.ok) {
				setError(await readError(res, `Save failed (${res.status})`));
				setBusy(false);
				return;
			}
			const data = await res.json() as { style: TeachingStyleCard };
			await onSaved(data.style);
		} catch {
			setError("Save failed — network error. Try again.");
			setBusy(false);
		}
	};

	const title = editor.mode === "edit" ? "Edit style" : editor.mode === "duplicate" ? "Duplicate style" : "New style";
	const disabled = loading || busy;
	const label = "mb-1 block font-ui text-xs text-muted-foreground";

	return (
		<>
		<HostDialog
			open
			aria-label={title}
			onClose={requestClose}
			backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center lh-scrim" }}
			frame={<div data-testid="teaching-style-dialog" onClick={(e) => e.stopPropagation()} className="flex max-h-[calc(100dvh-2rem)] w-[40rem] max-w-[calc(100vw-2rem)] flex-col overflow-y-auto rounded-xl border lh-surface-raised p-5 shadow-md" />}
		>
			<h2 className="text-sm font-medium text-foreground">{title}</h2>
			<div className="mt-4 grid gap-3">
				<label className="block">
					<span className={label}>Name</span>
					<input type="text" data-testid="teaching-style-name" value={name} disabled={disabled} onChange={(e) => setName(e.target.value)} className={fieldClass} />
				</label>
				<label className="block">
					<span className={label}>Description</span>
					<input type="text" data-testid="teaching-style-description" value={description} disabled={disabled} onChange={(e) => setDescription(e.target.value)} className={fieldClass} />
				</label>
				<div>
					<span id="teaching-style-icon-label" className={label}>Icon</span>
					<div role="radiogroup" aria-labelledby="teaching-style-icon-label" className="flex flex-wrap gap-1.5">
						{TEACHING_STYLE_ICONS.map((name) => {
							const Icon = ICONS[name];
							const selected = icon === name;
							return (
								<button
									key={name}
									type="button"
									role="radio"
									aria-checked={selected}
									aria-label={name}
									title={name}
									data-testid={`teaching-style-icon-${name}`}
									disabled={disabled}
									onClick={() => setIcon(name)}
									className={cn(
										"relative flex size-8 cursor-pointer items-center justify-center rounded-md border transition-colors motion-reduce:transition-none after:absolute after:-inset-1.5 after:content-[''] focus-visible:ring-1 focus-visible:ring-foreground/40 focus-visible:outline-none disabled:opacity-50",
										selected ? "border-primary bg-accent text-foreground" : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
									)}
								>
									<Icon aria-hidden="true" className="size-4" />
								</button>
							);
						})}
					</div>
				</div>
				<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
					<label className="flex items-center gap-2 font-ui text-xs text-muted-foreground">
						Start from
						<ThinSelect value={startFrom} ariaLabel="Start from" testid="teaching-style-start-from" disabled={disabled} onChange={requestStartFrom}>
							<option value="">Empty</option>
							{styles.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
						</ThinSelect>
					</label>
					<label className="flex cursor-pointer items-center gap-2 font-ui text-xs text-foreground">
						<input type="checkbox" data-testid="teaching-style-base" checked={base} disabled={disabled} onChange={(e) => setBase(e.target.checked)} className="size-4 accent-primary" />
						Include the LearnHarness base
					</label>
				</div>
				<label className="block">
					<span className={label}>Instructions</span>
					<textarea
						data-testid="teaching-style-body"
						value={body}
						disabled={disabled}
						spellCheck={false}
						onChange={(e) => setBody(e.target.value)}
						className={cn(fieldClass, "h-44 resize-none leading-relaxed")}
					/>
				</label>
			</div>
			{error && <p role="alert" data-testid="teaching-style-error" className="mt-3 text-xs text-destructive">{error}</p>}
			<div className="sticky bottom-0 mt-4 flex items-center justify-between gap-2 bg-card pt-3">
				<p className="font-ui text-xs text-muted-foreground">Changes apply to new sessions.</p>
				<div className="flex gap-2">
					<button type="button" data-testid="teaching-style-cancel" onClick={() => void requestClose()} disabled={busy} className="cursor-pointer rounded-md px-3 py-2 text-sm text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40">Cancel</button>
					<button type="button" data-testid="teaching-style-save" onClick={() => void save()} disabled={disabled} className="cursor-pointer rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40">
						{busy ? "Saving…" : "Save"}
					</button>
				</div>
			</div>
		</HostDialog>
		{confirm?.kind === "discard" && (
			<ConfirmDialog label="Discard changes" title="Discard changes?" message="Your edits to this style have not been saved." confirmLabel="Discard" cancelLabel="Keep editing" onCancel={() => setConfirm(null)} onConfirm={onClose} />
		)}
		{confirm?.kind === "replace" && (
			<ConfirmDialog
				label="Replace instructions"
				title="Replace instructions?"
				message="Starting from another style replaces the instructions you have written."
				confirmLabel="Replace"
				cancelLabel="Cancel"
				onCancel={() => setConfirm(null)}
				onConfirm={() => { const id = confirm.id; setConfirm(null); void chooseStartFrom(id); }}
			/>
		)}
		</>
	);
}
