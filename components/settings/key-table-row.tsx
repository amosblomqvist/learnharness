"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";
import type { AuthKeyStatus } from "@/src/core";

/** A successful response commits the key; callers refresh their masked rows. */
export async function changeAuthKey(id: string, value?: string): Promise<string | null> {
	const saving = value !== undefined;
	const response = await fetch(`/api/keys/${id}`, saving ? {
		method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ value }),
	} : { method: "DELETE" }).catch(() => null);
	if (!response) return `Could not confirm ${saving ? "save" : "deletion"}. Check your connection and try again.`;
	if (!response.ok) {
		const body = await response.json().catch(() => null) as { error?: unknown } | null;
		return typeof body?.error === "string" ? body.error : `${saving ? "Save" : "Delete"} failed (${response.status})`;
	}
	return null;
}

/** The minimal status line, e.g. "…ab12 · 64 chars" (" · env" marks an
 *  environment-owned value — the row itself is read-only then). Pure. */
export function keyStatusLine(status: AuthKeyStatus): string {
	if (!status.present || !status.masked) return "not set";
	const tail = status.masked.replace(/ \((\d+) chars\)$/, "");
	const chars = status.masked.match(/\((\d+) chars\)$/)?.[1] ?? "?";
	return `${tail} · ${chars}${status.source === "env" ? " · env" : ""}`;
}

/** One table row: label left, tiny docs link + status right. Writable
 *  rows click-unfold an editor beneath (owner interaction); env-owned
 *  rows are dimmed and read-only (a paste box there would mislead). */
export function KeyTableRow({
	label,
	docsUrl,
	hint,
	status,
	visible = true,
	escapeFolds = false,
	expanded,
	onToggle,
	onSave,
	onDelete,
	onCancel,
	testid,
}: {
	label: string;
	/** The "Get a key ↗" target — curated keys carry one. */
	docsUrl?: string;
	hint?: string;
	status: AuthKeyStatus;
	/** Keep the owner mounted while its dictation engine is not selected. */
	visible?: boolean;
	/** Setup has no enclosing Settings editor layer. Fold only this leaf. */
	escapeFolds?: boolean;
	expanded: boolean;
	onToggle: () => void;
	onSave: (value: string) => Promise<string | null>;
	onDelete?: () => Promise<string | null>;
	/** Folds the editor (owner, fix wave: the way OUT of a paste prompt
	 *  must be visible — Cancel beside Save/Delete, not only Esc). */
	onCancel: () => void;
	testid: string;
}) {
	const envOwned = status.source === "env";
	const [value, setValue] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const layers = useOptionalInteractionLayers();
	const triggerRef = useRef<HTMLButtonElement>(null);
	const returnFromEscape = useRef(false);
	useLayoutEffect(() => {
		if (expanded || !returnFromEscape.current) return;
		returnFromEscape.current = false;
		if (isInteractionScopeEligible(triggerRef.current, layers)) triggerRef.current!.focus();
	}, [expanded, layers]);

	async function save() {
		if (!value.trim() || busy) return;
		setBusy(true);
		setError(null);
		const err = await onSave(value);
		if (err) setError(err);
		else setValue("");
		setBusy(false);
	}

	async function remove() {
		if (busy || !onDelete) return;
		setBusy(true);
		setError(null);
		const err = await onDelete();
		if (err) setError(err);
		setBusy(false);
	}

	// Retain the draft owner but no focus targets while another engine is selected.
	if (!visible) return null;

	// INLINE editing (owner, fix wave: "type the keys in line — more
	// table-like"): the expanded row becomes the editor itself — label
	// left, the paste field filling the middle, Save | Cancel (| Delete)
	// right — instead of a second line beneath the row.
	if (expanded && !envOwned) {
		return (
			<div data-testid={testid} onKeyDown={event => {
				if (!escapeFolds || event.key !== "Escape" || event.nativeEvent.isComposing || event.defaultPrevented) return;
				event.preventDefault();
				event.stopPropagation();
				returnFromEscape.current = true;
				onCancel();
			}}>
				<div className="flex items-center gap-2 rounded-sm px-1 py-1.5" data-testid={`${testid}-editor`}>
					<span className="shrink-0 font-ui text-xs text-foreground">{label}</span>
					<input
						type="text"
						value={value}
						onChange={(e) => setValue(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter") void save();
						}}
						placeholder="Paste key…"
						aria-label={`${label} key`}
						data-testid={`${testid}-input`}
						disabled={busy}
						autoFocus
						className="h-7 min-w-0 flex-1 rounded-sm border border-border bg-background px-1.5 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/50"
					/>
					<button
						type="button"
						onClick={() => void save()}
						disabled={busy || !value.trim()}
						data-testid={`${testid}-save`}
						className="shrink-0 text-xs text-foreground underline-offset-2 hover:underline disabled:text-muted-foreground/40 disabled:no-underline"
					>
						Save
					</button>
					<button
						type="button"
						onClick={onCancel}
						disabled={busy}
						data-testid={`${testid}-cancel`}
						className="shrink-0 text-xs text-muted-foreground/70 underline-offset-2 hover:text-foreground hover:underline"
					>
						Cancel
					</button>
					{status.present && status.source === "file" && onDelete && (
						<button
							type="button"
							onClick={() => void remove()}
							disabled={busy}
							data-testid={`${testid}-delete`}
							className="shrink-0 text-xs text-muted-foreground/70 underline-offset-2 hover:text-error hover:underline"
						>
							Delete
						</button>
					)}
				</div>
				{hint && <p className="px-1 text-xs text-muted-foreground">{hint}</p>}
				{error && (
					<p role="alert" data-testid={`${testid}-error`} className="px-1 text-xs text-error">
						{error}
					</p>
				)}
			</div>
		);
	}

	return (
		<div data-testid={testid} className={envOwned ? "opacity-40" : undefined}>
			<button
				ref={triggerRef}
				type="button"
				aria-expanded={expanded}
				data-testid={`${testid}-row`}
				onClick={() => !envOwned && onToggle()}
				className={`flex w-full items-center justify-between gap-3 rounded-sm px-1 py-1.5 text-left ${
					envOwned ? "cursor-default" : "cursor-pointer transition-colors hover:bg-accent/50"
				}`}
			>
				<span className="font-ui text-xs text-foreground">{label}</span>
				<span className="flex items-center gap-2">
					{docsUrl && (
						<a
							href={docsUrl}
							target="_blank"
							rel="noreferrer"
							onClick={(e) => e.stopPropagation()}
							className="text-[10px] text-muted-foreground/60 underline-offset-2 hover:text-foreground hover:underline"
						>
							key ↗
						</a>
					)}
					<span data-testid={`${testid}-status`} className="font-mono text-[11px] text-muted-foreground">
						{keyStatusLine(status)}
					</span>
				</span>
			</button>
			{error && (
				<p role="alert" data-testid={`${testid}-error`} className="pl-6 text-xs text-error">
					{error}
				</p>
			)}
		</div>
	);
}
