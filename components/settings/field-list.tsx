"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { HostDialog } from "@/components/host-dialog";
import { outlineText } from "@/src/core";
import type { FieldsView } from "@/components/graph/use-field-tags";
import { SettingsGroup, SettingsRow } from "./controls";

const quiet = "rounded-sm border border-border px-2.5 py-1 font-ui text-xs text-foreground transition-colors hover:bg-jlt-hover disabled:opacity-40";

/** Settings → Knowledge graph → Fields: the list claims are filed under,
 *  editable as an indented outline, with a reset to Wikipedia's list. */
export function FieldListGroup() {
	const [view, setView] = useState<FieldsView | null>(null);
	const [editing, setEditing] = useState(false);
	const [busy, setBusy] = useState(false);
	const load = useCallback(() => {
		fetch("/api/graph/fields", { cache: "no-store" })
			.then((r) => (r.ok ? (r.json() as Promise<FieldsView>) : null))
			.then((v) => { if (v) setView(v); })
			.catch(() => {});
	}, []);
	useEffect(() => { load(); }, [load]);
	const changed = () => { load(); window.dispatchEvent(new CustomEvent("lh:graph-revision")); };
	const reset = async () => {
		setBusy(true);
		try { await fetch("/api/graph/fields/list", { method: "DELETE" }); changed(); } finally { setBusy(false); }
	};
	const revision = view?.attribution.revision;
	return (
		<SettingsGroup label="Fields" testid="group-graph-fields">
			<SettingsRow
				label="Field list"
				hint={view ? `${view.attribution.edited ? "Edited from" : "From"} Wikipedia's Outline of academic disciplines${revision ? `, revision ${revision}` : ""} (${view.attribution.license})` : undefined}
				testid="graph-row-field-list"
			>
				<button type="button" data-testid="edit-field-list" className={quiet} disabled={!view} onClick={() => setEditing(true)}>Edit</button>
			</SettingsRow>
			{view?.attribution.edited && (
				<SettingsRow label="Reset to Wikipedia's list" hint="Claims filed under removed fields are filed again" testid="graph-row-field-reset">
					<button type="button" data-testid="reset-field-list" className={quiet} disabled={busy} onClick={() => void reset()}>Reset</button>
				</SettingsRow>
			)}
			{editing && view && <FieldListEditor initial={outlineText(view.tree)} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); changed(); }} />}
		</SettingsGroup>
	);
}

function FieldListEditor({ initial, onClose, onSaved }: { initial: string; onClose: () => void; onSaved: () => void }) {
	const [text, setText] = useState(initial);
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const titleId = useId();
	const fieldRef = useRef<HTMLTextAreaElement>(null);
	const save = async () => {
		setSaving(true);
		setError(null);
		try {
			const res = await fetch("/api/graph/fields/list", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
			const body = await res.json() as { error?: string; line?: number };
			if (!res.ok) { setError(`Line ${body.line ?? 1}: ${body.error ?? "Couldn't save the list."}`); return; }
			onSaved();
		} catch {
			setError("Couldn't save the list.");
		} finally {
			setSaving(false);
		}
	};
	return (
		<HostDialog open aria-labelledby={titleId} initialFocusRef={fieldRef}
			onClose={() => { if (saving) return "blocked"; onClose(); return "closed"; }}
			backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-black/50" }}
			frame={<div data-testid="field-list-editor" className="lh-pop flex h-[80vh] w-[40rem] max-w-[calc(100vw-2rem)] flex-col rounded-lg border bg-card p-5" onClick={(e) => e.stopPropagation()} />}
		>
			<h2 id={titleId} className="font-ui text-base font-normal text-foreground">Field list</h2>
			<p className="mt-1 font-ui text-xs text-jlt-mute">One field per line. Indent two spaces to nest a field under the one above.</p>
			<textarea ref={fieldRef} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} aria-label="Field list"
				className="mt-3 min-h-0 flex-1 resize-none rounded-sm border border-border bg-jlt-sunk p-3 font-mono text-xs leading-5 text-foreground focus:border-jlt-faint focus:outline-none" />
			{error && <p role="alert" className="mt-2 font-ui text-xs text-bad">{error}</p>}
			<div className="mt-3 flex justify-end gap-2">
				<button type="button" onClick={onClose} disabled={saving} className="rounded-sm px-3 py-1.5 font-ui text-[13px] text-jlt-mute transition-colors hover:text-foreground">Cancel</button>
				<button type="button" onClick={() => void save()} disabled={saving}
					className="rounded-sm bg-primary px-3 py-1.5 font-ui text-[13px] font-medium text-primary-foreground transition-[opacity,transform] hover:opacity-90 active:scale-[0.97] disabled:opacity-40">Save</button>
			</div>
		</HostDialog>
	);
}
