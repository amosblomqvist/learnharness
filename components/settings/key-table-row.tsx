"use client";

import { useEffect, useRef, useState } from "react";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";
import type { AuthKeyStatus } from "@/src/core";

/** A successful response commits the key; callers refresh their masked rows. */
export async function changeAuthKey(id: string, value?: string): Promise<string | null> {
	const saving = value !== undefined;
	const response = await fetch(`/api/keys/${encodeURIComponent(id)}`, saving ? {
		method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ value }),
	} : { method: "DELETE" }).catch(() => null);
	if (!response) return `Could not confirm ${saving ? "save" : "deletion"}. Check your connection and try again.`;
	if (!response.ok) {
		const body = await response.json().catch(() => null) as { error?: unknown } | null;
		return typeof body?.error === "string" ? body.error : `${saving ? "Save" : "Delete"} failed (${response.status})`;
	}
	return null;
}

const fieldClass = "h-7 min-w-0 flex-1 truncate rounded-sm border border-border bg-background px-2 font-mono text-xs";
const statusClass = "max-w-56 shrink-0 truncate text-right font-mono text-xs tabular-nums text-muted-foreground";
const actionClass = "shrink-0 text-xs underline-offset-2 hover:underline disabled:opacity-40";

/** Writable credentials edit in place. Environment-owned credentials and
 * unknown stored variables have the same outline but no editor. */
export function KeyTableRow({
	label, docsUrl, hint, status, visible = true, expanded = false, discardOnCancel = false, edgeToEdge = false,
	onToggle, onSave, onDelete, onCancel, testid,
}: {
	label: string;
	docsUrl?: string;
	hint?: string;
	status: AuthKeyStatus;
	/** Keep the draft mounted when a pending row or dictation engine is hidden. */
	visible?: boolean;
	expanded?: boolean;
	/** Inside a SettingsCard (px-3.5): spill the hover fill edge-to-edge
	 *  (Twig e778a76b) instead of insetting it by the card padding. */
	edgeToEdge?: boolean;
	/** Cancel abandons an Add flow; folding an existing row retains its draft. */
	discardOnCancel?: boolean;
	onToggle?: () => void;
	onSave?: (value: string) => Promise<string | null>;
	onDelete?: () => Promise<string | null>;
	onCancel?: () => void;
	testid: string;
}) {
	const envOwned = status.source === "env";
	const editing = visible && expanded && !envOwned && !!onSave;
	const fieldText = status.present ? status.masked : "Paste key…";
	const [value, setValue] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const layers = useOptionalInteractionLayers();
	const rowRef = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const restoreTrigger = useRef(false);
	useEffect(() => {
		if (editing) {
			if (isInteractionScopeEligible(inputRef.current, layers)) inputRef.current!.focus();
		} else if (restoreTrigger.current) {
			restoreTrigger.current = false;
			if (isInteractionScopeEligible(triggerRef.current, layers)) triggerRef.current!.focus();
		}
	}, [editing, layers]);

	function finish(keepDraft = false) {
		if (!keepDraft) { setValue(""); setError(null); }
		restoreTrigger.current = !!rowRef.current?.contains(document.activeElement) || document.activeElement === document.body;
		onCancel?.();
	}

	async function write(action: () => Promise<string | null>) {
		if (busy) return;
		setBusy(true);
		setError(null);
		const err = await action();
		if (err) setError(err);
		else finish();
		setBusy(false);
	}

	if (!visible) return null;
	const clickable = !editing && !envOwned && !!onToggle;
	const rowShell = edgeToEdge ? "-mx-3.5 w-[calc(100%+1.75rem)] px-3.5" : "px-1";
	const noteClass = edgeToEdge ? "px-3.5" : "px-1";
	return (
		<div ref={rowRef} data-testid={testid} onKeyDown={event => {
			if (!editing || event.key !== "Escape" || event.nativeEvent.isComposing || event.defaultPrevented) return;
			layers?.claimEscape(event);
			event.preventDefault();
			finish(true);
		}}>
			<div className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2.5 ${rowShell}${clickable && edgeToEdge ? " transition-colors hover:bg-accent/50" : ""}`} data-testid={`${testid}-${editing ? "editor" : "row"}`}>
				<div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
					<span className="wrap-anywhere font-ui text-sm font-medium text-foreground">{label}</span>
					{docsUrl && !status.present && <a href={docsUrl} target="_blank" rel="noreferrer" aria-label={`Get key for ${label}`}
						className="text-[10px] whitespace-nowrap text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">key ↗</a>}
				</div>
				<div className={editing ? "flex min-w-0 flex-1 basis-44 items-center gap-2" : "flex shrink-0 items-center justify-end gap-2"}>
					{editing ? <>
						<input ref={inputRef} type="text" value={value} onChange={event => setValue(event.target.value)}
							onKeyDown={event => {
								if (event.key !== "Enter" || event.nativeEvent.isComposing || !value.trim()) return;
								event.preventDefault();
								void write(() => onSave(value));
							}}
							placeholder={fieldText ?? undefined} aria-label={`${label} key`} data-testid={`${testid}-input`}
							disabled={busy} autoComplete="off" spellCheck={false}
							className={`${fieldClass} text-foreground outline-none placeholder:text-muted-foreground focus:border-muted-foreground/50`} />
						{value ? <button type="button" data-testid={`${testid}-save`} disabled={busy || !value.trim()}
							onClick={() => void write(() => onSave(value))} className={`${actionClass} text-foreground`}>Save</button>
							: status.present && status.source === "file" && onDelete && <button type="button" data-testid={`${testid}-delete`}
								disabled={busy} onClick={() => void write(onDelete)} className={`${actionClass} text-muted-foreground hover:text-error`}>Delete</button>}
						<button type="button" data-testid={`${testid}-cancel`} disabled={busy} onClick={() => finish(!discardOnCancel)}
							className={`${actionClass} text-muted-foreground hover:text-foreground`}>Cancel</button>
					</> : !envOwned && onToggle ? <button ref={triggerRef} type="button" onClick={onToggle} data-testid={`${testid}-field`}
						aria-expanded={false} aria-label={`${label} key: ${status.present ? "Edit saved key" : "Paste key"}`}
						className={`${statusClass} cursor-pointer transition-colors hover:text-foreground`}>
						<span data-testid={`${testid}-status`}>{fieldText}</span>
					</button> : <span data-testid={`${testid}-status`} className={statusClass}>
						{status.present ? status.masked : "Not set"}
					</span>}
				</div>
			</div>
			{envOwned && status.present && <p data-testid={`${testid}-env-explanation`} className={`wrap-anywhere ${noteClass} pb-2.5 text-xs leading-relaxed text-muted-foreground`}>
				Read-only here: set by the <code>{status.id}</code> environment variable. To change it, update the environment and restart LearnHarness.
			</p>}
			{editing && hint && <p className={`${noteClass} pb-1 text-xs text-muted-foreground`}>{hint}</p>}
			{error && <p role="alert" data-testid={`${testid}-error`} className={`${noteClass} pb-1 text-xs text-error`}>{error}</p>}
		</div>
	);
}
