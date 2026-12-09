"use client";
/**
 * The Keys section (wave-5 polish, 2026-09-21 — owner design): a MINIMAL
 * key-value table. Provider left, masked key right, no description hints
 * (they took too much space), the "Get a key ↗" link a tiny muted guest.
 * Clicking a writable row unfolds a paste field + Save (+ Delete for a
 * file-sourced value) beneath it; Esc or a second click folds it away.
 * The Add-provider control is the LAST ROW of the table and uses the
 * app's shared dropdown look (ProviderMenuList — fuzzy search over the
 * 33 pi-ai providers).
 *
 * Owner rulings carried in:
 *  - Env-owned rows (a real environment variable owns the name — dev
 *    .env.local or launch env) render READ-ONLY + dimmed, no paste field:
 *    a paste box on a key the UI cannot make live would mislead.
 *  - OpenRouter is NOT special: one provider among 33, a row only when
 *    stored, otherwise it lives in the Add dropdown like everyone else.
 *  - Providers groups API keys, subscriptions, dictation and search.
 *    Unknown variables stay masked/read-only at the end of Model API keys.
 *
 * API: GET /api/keys (masked statuses + the providers array), PUT
 * /api/keys/:id (shape-gated 400s land inline), DELETE. Saves take
 * effect immediately. Plaintext never returns from the store.
 */

import { useEffect, useRef, useState } from "react";
import { listNamedKeys, saveNamedKey, deleteNamedKey, setActiveNamedKey, getActiveProviderKey } from "@/src/server/keys.ts";
import type { NamedKey } from "@/src/core/auth-keys.ts";
import {
	AUTH_KEYS,
	CUSTOM_MODEL_DEFAULT_CONTEXT_WINDOW,
	CUSTOM_MODEL_DEFAULT_MAX_TOKENS,
	CUSTOM_PROVIDER,
	normalizeBaseUrl,
	type AuthKeyStatus,
	type AuthProviderInfo,
	type CustomModel,
	type CustomModelOverride,
} from "@/src/core";
import { SettingsGroup } from "./controls.tsx";
import { SubscriptionConnections } from "./subscription-connections.tsx";
import { ClaudeCodeInstallationStatus } from "./claude-code-status.tsx";
import { ProviderMenuList } from "./model-menu.tsx";
import { useInteractionLayer, useInteractionLayers, useOptionalInteractionLayers } from "@/components/interaction-layers";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";
import { MenuShell } from "@/components/menu-shell";
import { notifySettingsSaved } from "@/components/settings-signal";
import { DictationLanguageSetting } from "@/components/dictation-language";
import { useDictationLanguage } from "@/components/dictation-preference";
import { CustomDictationSettings, DictationEngineSetting, GroqDictationModelSetting, ParakeetDictationSettings } from "./dictation-settings";

/** One pi-ai provider with plain API-key auth (the Platform seam —
 *  derived from pi-ai's own env-key table; no drift possible). */
export type ProviderKeyInfo = AuthProviderInfo;

interface KeysResponse {
	keys: AuthKeyStatus[];
	providers?: ProviderKeyInfo[];
}

/** The custom endpoint's non-secret status (GET /api/custom-provider). */
interface CustomStatus {
	keyReuseRequired: boolean;
	revision: string;
	authMode: "keyless" | "apiKey";
	keySource: "env" | "file" | "none";
	baseUrl: string;
	models: CustomModel[];
	/** User pins by model id (context / max output / thinking). */
	overrides: Record<string, CustomModelOverride>;
	manualModels: string[];
	keyPresent: boolean;
}

async function readCustomStatus(inspectKey = false): Promise<CustomStatus> {
	const response = await fetch(`/api/custom-provider${inspectKey ? "?authMode=apiKey" : ""}`);
	if (!response.ok) throw new Error("Unable to load custom configuration.");
	const cp = await response.json() as Partial<CustomStatus>;
	return { keyReuseRequired: Boolean(cp.keyReuseRequired), revision: response.headers.get("etag") ?? "", authMode: cp.authMode ?? "keyless", keySource: cp.keySource ?? "none", baseUrl: cp.baseUrl ?? "", models: cp.models ?? [], overrides: cp.overrides ?? {}, manualModels: cp.manualModels ?? [], keyPresent: Boolean(cp.keyPresent) };
}

/** The curated tools group, pinned by id (the catalog owns the copy;
 *  these ids are the contract). Derived from the catalog (search wave,
 *  2026-09-20: the Google CSE pair retired, Tavily + Brave joined) — the
 *  section can never drift from core/auth-keys.ts again. */
const TOOL_IDS = AUTH_KEYS.map((k) => k.id) as readonly string[];

/** The custom endpoint's synthetic Add-provider entry (offered only while unconfigured). */
export const CUSTOM_PROVIDER_INFO: ProviderKeyInfo = {
	id: CUSTOM_PROVIDER.id,
	envVar: CUSTOM_PROVIDER.envVar,
	label: CUSTOM_PROVIDER.label,
};

/** The classification driving the table groups. Pure — exported for
 *  tests. OpenRouter is un-pinned (wave-5 owner ruling): no synthesis,
 *  no special row — it rides the same provider classification. */
export function classifyKeys(
	statuses: readonly AuthKeyStatus[],
	providers: readonly ProviderKeyInfo[] | undefined,
): {
	/** Stored provider keys (env or file), in GET order. */
	providerRows: AuthKeyStatus[];
	/** The curated tools rows (synthesized when absent — always shown,
	 *  they carry the docs links a first boot needs). */
	toolRows: AuthKeyStatus[];
	/** Unknown file vars — preserved, read-only. */
	unknownRows: AuthKeyStatus[];
	/** Providers without a stored key — the Add dropdown's options. */
	addable: ProviderKeyInfo[];
} {
	const byId = new Map(statuses.map((s) => [s.id, s]));
	const isTool = (id: string) => (TOOL_IDS as readonly string[]).includes(id);
	const providerEnv = new Set((providers ?? []).flatMap(({ envVar, legacyEnvVar }) =>
		legacyEnvVar ? [envVar, legacyEnvVar] : [envVar]));
	const synth = (id: string): AuthKeyStatus => ({
		id,
		info: null,
		present: false,
		masked: null,
		source: "none",
		shadowedByEnv: false,
	});
	const providerRows: AuthKeyStatus[] = [];
	const unknownRows: AuthKeyStatus[] = [];
	for (const s of statuses) {
		if (isTool(s.id)) continue;
		// The custom endpoint's key has its OWN home (the Custom endpoint
		// section), so it never shows here — not as a provider row, not as an
		// "other stored variable".
		if (s.id === CUSTOM_PROVIDER.envVar) continue;
		if (providerEnv.has(s.id) || (!s.info && providers === undefined)) providerRows.push(s);
		else if (!s.info) unknownRows.push(s);
		// (pre-interlude catalogs: a curated-but-unclassified status still
		// renders as a provider row so nothing disappears)
		else providerRows.push(s);
	}
	return {
		providerRows,
		toolRows: TOOL_IDS.map((id) => byId.get(id) ?? synth(id)),
		unknownRows,
		addable: (providers ?? []).filter((p) => !byId.has(p.envVar)),
	};
}

/** A key row names its credential, not whichever provider sorts first.
 * Pi exposes Zen and Go separately but both read OPENCODE_API_KEY. */
export function providerKeyLabel(id: string, providers: readonly ProviderKeyInfo[] | undefined): string | undefined {
	const matches = providers?.filter((p) => p.envVar === id);
	if (matches?.some((p) => p.id === "opencode") && matches.some((p) => p.id === "opencode-go")) return "OpenCode (Zen / Go)";
	if (providers?.some((p) => p.legacyEnvVar === id)) {
		if (id === "QWEN_TOKEN_PLAN_API_KEY") return "Qwen Token Plan";
		if (id === "QWEN_TOKEN_PLAN_CN_API_KEY") return "Qwen Token Plan CN";
	}
	return matches?.[0]?.label;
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
function KeyTableRow({
	label,
	docsUrl,
	status,
	visible = true,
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
	status: AuthKeyStatus;
	/** Keep the owner mounted while its dictation engine is not selected. */
	visible?: boolean;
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
			<div data-testid={testid}>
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

/** The Add-provider control — the table's last row, the app's shared
 *  dropdown look (portaled menu, the search + arrow-walk machine). */
function AddProviderRow({
	addable,
	onPick,
}: {
	addable: ProviderKeyInfo[];
	onPick: (p: ProviderKeyInfo) => void;
}) {
	const [open, setOpen] = useState(false);
	const anchorRef = useRef<HTMLDivElement>(null);
	const interactions = useInteractionLayers();

	useEffect(() => {
		if (!open) return;
		const onPointerDown = (e: PointerEvent) => {
			if (!interactions.isElementEligible(document.querySelector<HTMLElement>('[data-testid="add-provider-menu"]'))) return;
			const target = e.target as Node;
			if (anchorRef.current?.contains(target)) return;
			if (target instanceof Element && target.closest("[data-lh-menu]")) return;
			if (target instanceof Element && target.closest('[role="dialog"]')) setOpen(false);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [open, interactions]);

	return (
		<div ref={anchorRef} className="relative">
			<button
				type="button"
				aria-expanded={open}
				data-testid="add-provider"
				onClick={() => setOpen((v) => !v)}
				className="flex w-full items-center justify-between gap-3 rounded-sm px-1 py-1.5 text-left font-ui text-xs text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
			>
				<span>+ Add a provider</span>
				{addable.length > 0 && <span className="font-mono text-[11px]">{addable.length}</span>}
			</button>
			{open && (
				<MenuShell
					anchorRef={anchorRef}
					testid="add-provider-menu"
					onClose={() => { setOpen(false); return "closed"; }}
					preferredSide="down"
					menuClass="flex w-72 flex-col rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
				>
					{/* Close on pick (owner, fix wave): a chosen provider ends
					    the dropdown — the paste row is the next step. */}
					<ProviderMenuList
						providers={addable}
						onPick={(p) => {
							setOpen(false);
							onPick(p);
						}}
					/>
				</MenuShell>
			)}
		</div>
	);
}

const DICTATION_KEY_ROWS = [
	{ engine: "deepgram", id: "DEEPGRAM_API_KEY", row: "DEEPGRAM_API_KEY", label: "Deepgram API key", testid: "key-deepgram_api_key" },
	{ engine: "openai", id: "OPENAI_API_KEY", row: "dictation:OPENAI_API_KEY", label: "OpenAI API key", testid: "dictation-key-openai" },
	{ engine: "groq", id: "GROQ_API_KEY", row: "dictation:GROQ_API_KEY", label: "Groq API key", testid: "dictation-key-groq" },
] as const;
const CUSTOM_DICTATION_ROW = "dictation:custom";
const isDictationEditor = (row: string | null) => row === CUSTOM_DICTATION_ROW || DICTATION_KEY_ROWS.some(item => item.row === row);

export function KeysSection({
	/** A deep-linked row to unfold on arrival (zero-keys wave): the
	 *  dictation error's click lands here on DEEPGRAM_API_KEY. Followed
	 *  while mounted too — the settings dialog's while-open retarget
	 *  pattern. undefined = nothing seeded. */
	initialRow,
}: {
	initialRow?: string;
}) {
	const { section: dictation, selectedEngine: engine, load: loadDictationConfig } = useDictationLanguage();
	const [statuses, setStatuses] = useState<AuthKeyStatus[] | null>(null);
	const [providers, setProviders] = useState<ProviderKeyInfo[] | undefined>(undefined);
	const [loading, setLoading] = useState(true);
	/** The unfolded row (its id), null = all folded. Seeded by the
	 *  deep-link (initialRow) and re-followed when it retargets. */
	const [openRow, setOpenRow] = useState<string | null>(initialRow ?? null);
	/** The paste editor for a freshly chosen Add-provider target. */
	const [adding, setAdding] = useState<ProviderKeyInfo | null>(null);
	/** Named keys being edited per provider (envVar -> open). */
	const [namedKeyEditors, setNamedKeyEditors] = useState<Set<string>>(new Set());
	/** Named key being renamed per provider (envVar -> keyId). */
	const [renamingKey, setRenamingKey] = useState<{ envVar: string; keyId: string } | null>(null);
	/** Rename draft value. */
	const [renameDraft, setRenameDraft] = useState("");
	/** Cached named keys per provider env var. */
	const [namedKeysCache, setNamedKeysCache] = useState<Record<string, NamedKey[]>>({});
	// Only previously opened providers are cached. Escape folds their editors
	// without destroying drafts; explicit Save/Cancel still discard them.
	const [addingEditors, setAddingEditors] = useState<ProviderKeyInfo[]>([]);
	const [addError, setAddError] = useState<string | null>(null);
	/** The custom endpoint's status + whether its connect editor is open. */
	const [custom, setCustom] = useState<CustomStatus | null>(null);
	const [addingCustom, setAddingCustom] = useState(false);
	const [customEditorMounted, setCustomEditorMounted] = useState(false);
	const engineRow = engine === "custom" ? CUSTOM_DICTATION_ROW : DICTATION_KEY_ROWS.find(item => item.engine === engine)?.row;
	const hiddenEditor = isDictationEditor(openRow) && engineRow !== openRow;
	// A switch folds the old editor, but its mounted owner retains the draft.
	useEffect(() => {
		if (hiddenEditor && dictation !== undefined && statuses !== null) setOpenRow(null);
	}, [hiddenEditor, dictation, statuses]);
	const editorScopeRef = useRef<HTMLDivElement>(null);
	useInteractionLayer({
		kind: "view", rootRef: editorScopeRef,
		enabled: (openRow !== null && !hiddenEditor) || adding !== null || addingCustom,
		onClose: () => {
			setOpenRow(null);
			setAdding(null);
			setAddingCustom(false);
			return "closed";
		},
	});
	function toggleDictationEditor(row: string) {
		setAdding(null);
		setAddingCustom(false);
		setOpenRow(previous => previous === row ? null : row);
	}
	function foldDictationEditor(row: string) {
		setOpenRow(previous => previous === row ? null : previous);
	}
	const discardCustomEditor = () => { setAddingCustom(false); setCustomEditorMounted(false); };
	const discardProviderEditor = (id: string) => {
		setAdding(null);
		setAddingEditors(editors => editors.filter(provider => provider.id !== id));
	};

	const reload = async () => {
		try {
			const body = (await fetch("/api/keys").then((r) => r.json())) as KeysResponse;
			setStatuses(body.keys ?? []);
			if (body.providers) setProviders(body.providers);
		} catch {
			setStatuses([]);
		} finally {
			setLoading(false);
		}
		// Best-effort and independent: the custom endpoint's status must never
		// blank the provider-key list above if its fetch fails.
		try {
			setCustom(await readCustomStatus());
		} catch {
			/* custom status unavailable — leave it unset */
		}
		// Pre-load named keys for all stored providers so the UI can show them immediately.
		try {
			const providerEnvVars = (statuses ?? [])
				.filter(s => !TOOL_IDS.includes(s.id) && s.id !== CUSTOM_PROVIDER.envVar)
				.map(s => s.id);
			await Promise.all(providerEnvVars.map(async (envVar) => {
				const keys = await fetchNamedKeys(envVar);
				setNamedKeysCache(prev => ({ ...prev, [envVar]: keys }));
			}));
		} catch {
			/* named keys pre-load failed — UI will lazy-load on demand */
		}
	};

	useEffect(() => {
		void reload();
		// Settings might have changed in another window while this section was closed.
		void loadDictationConfig(true).catch(() => {});
	}, [loadDictationConfig]);

	// The deep-link follow: a retarget while the section is open (the
	// same while-open pattern the dialog's section nav uses) unfolds the
	// named row; a fresh mount seeds it via the useState initializer.
	useEffect(() => {
		if (initialRow === "dictation") {
			setOpenRow(null);
			editorScopeRef.current?.querySelector('[data-testid="group-dictation"]')?.scrollIntoView?.({ block: "nearest" });
		} else if (initialRow !== undefined) setOpenRow(initialRow);
	}, [initialRow, loading]);

	async function saveKey(id: string, value: string): Promise<string | null> {
		const res = await fetch(`/api/keys/${id}`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ value }),
		}).catch(() => null);
		if (!res) return "Could not confirm save. Check your connection and try again.";
		if (!res.ok) {
			const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
			return typeof body?.error === "string" ? body.error : `Save failed (${res.status})`;
		}
		await reload();
		// The cross-surface keys signal (zero-keys wave): the zero-keys pill,
		// the setup dialog's stage advance, and any other keys reader hear
		// that a key landed — deletions included (see deleteKey below).
		notifySettingsSaved("keys");
		return null;
	}

	async function deleteKey(id: string): Promise<string | null> {
		const res = await fetch(`/api/keys/${id}`, { method: "DELETE" }).catch(() => null);
		if (!res) return "Could not confirm deletion. Check your connection and try again.";
		if (!res.ok) {
			const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
			return typeof body?.error === "string" ? body.error : `Delete failed (${res.status})`;
		}
		await reload();
		notifySettingsSaved("keys");
		return null;
	}

	/** Fetch all named keys for a provider env var. */
	async function fetchNamedKeys(envVar: string): Promise<NamedKey[]> {
		const res = await fetch(`/api/keys/${envVar}/named`).catch(() => null);
		if (!res?.ok) return [];
		const body = (await res.json().catch(() => null)) as { keys?: NamedKey[] } | null;
		return body?.keys ?? [];
	}

	/** Create a new named key for a provider. */
	async function createNamedKey(envVar: string, name: string, value: string, active?: boolean): Promise<string | null> {
		const res = await fetch(`/api/keys/${envVar}/named`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ name, value, active }),
		}).catch(() => null);
		if (!res) return "Could not confirm save. Check your connection and try again.";
		if (!res.ok) {
			const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
			return typeof body?.error === "string" ? body.error : `Save failed (${res.status})`;
		}
		await reload();
		notifySettingsSaved("keys");
		return null;
	}

	/** Update (rename or change value) a named key. */
	async function updateNamedKey(envVar: string, keyId: string, updates: { name?: string; value?: string; active?: boolean }): Promise<string | null> {
		const res = await fetch(`/api/keys/${envVar}/named/${keyId}`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(updates),
		}).catch(() => null);
		if (!res) return "Could not confirm save. Check your connection and try again.";
		if (!res.ok) {
			const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
			return typeof body?.error === "string" ? body.error : `Save failed (${res.status})`;
		}
		await reload();
		notifySettingsSaved("keys");
		return null;
	}

	/** Delete a named key. */
	async function removeNamedKey(envVar: string, keyId: string): Promise<string | null> {
		const res = await fetch(`/api/keys/${envVar}/named/${keyId}`, { method: "DELETE" }).catch(() => null);
		if (!res) return "Could not confirm deletion. Check your connection and try again.";
		if (!res.ok) {
			const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
			return typeof body?.error === "string" ? body.error : `Delete failed (${res.status})`;
		}
		await reload();
		notifySettingsSaved("keys");
		return null;
	}

	/** Set the active key for a provider. */
	async function setActiveKey(envVar: string, keyId: string): Promise<string | null> {
		const res = await fetch(`/api/keys/${envVar}/named/${keyId}`, {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ active: true }),
		}).catch(() => null);
		if (!res) return "Could not confirm save. Check your connection and try again.";
		if (!res.ok) {
			const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
			return typeof body?.error === "string" ? body.error : `Save failed (${res.status})`;
		}
		await reload();
		notifySettingsSaved("keys");
		return null;
	}

	/** Forget the custom endpoint (config + key server-side), same rhythm as
	 *  deleteKey: fire, re-read, broadcast so the catalog narrows everywhere. */
	async function disconnectCustom(revision: string): Promise<string | null> {
		const res = await fetch("/api/custom-provider", { method: "DELETE", headers: { "content-type": "application/json", "if-match": revision }, body: JSON.stringify({}) }).catch(() => null);
		if (!res?.ok) return res ? ((await res.json().catch(() => ({}))).error ?? "Disconnect failed.") : "Disconnect failed. Check your connection.";
		discardCustomEditor();
		await reload();
		notifySettingsSaved("keys");
		return null;
	}

	if (loading || statuses === null) {
		return <p className="px-6 py-5 text-xs text-muted-foreground/70">Loading keys…</p>;
	}

	const { providerRows, toolRows, unknownRows, addable } = classifyKeys(statuses, providers);
	const deepgram = toolRows.find(status => status.id === "DEEPGRAM_API_KEY")!;


	async function saveNewProvider(p: ProviderKeyInfo, value: string) {
		const err = await saveKey(p.envVar, value);
		if (err) setAddError(err);
		else {
			discardProviderEditor(p.id);
			setAddError(null);
		}
	}

	return (
		<div ref={editorScopeRef} className="contents">
			<SettingsGroup label="Model API keys" testid="group-provider-keys">
				{providerRows.map((status) => {
			const providerName = providerKeyLabel(status.id, providers) ?? status.info?.label ?? status.id;
			const namedKeys = namedKeysCache[status.id] ?? [];
			const hasNamedKeys = namedKeys.length > 0;
			const activeKey = namedKeys.find((k) => k.active);
			return (
				<div key={status.id} className="mb-2">
					{hasNamedKeys ? (
						<>
							<div className="flex items-center justify-between gap-3 rounded-sm px-1 py-1.5 text-left cursor-pointer transition-colors hover:bg-accent/50" onClick={() => setOpenRow(openRow === status.id ? null : status.id)}>
								<div className="flex items-center gap-2 min-w-0 flex-1">
									<span className="font-ui text-xs text-foreground">{providerName}</span>
									{activeKey && (
										<span className="text-[9px] bg-primary/10 text-primary-foreground px-1.5 py-0.5 rounded">active: {activeKey.name}</span>
									)}
								</div>
								<span data-testid={`key-${status.id}-status`} className="font-mono text-[11px] text-muted-foreground">
									{keyStatusLine(status)}
								</span>
							</div>
							<div className="ml-3 space-y-0.5">
								{namedKeys.map((namedKey) => (
									<NamedKeyRow
										key={namedKey.id}
										envVar={status.id}
										namedKey={namedKey}
										isActive={namedKey.active}
										onSaveName={async (keyId, name) => {
											const err = await updateNamedKey(status.id, keyId, { name });
											if (!err) setRenamingKey(null);
											return err;
										}}
										onSaveValue={async (keyId, value) => {
											const err = await updateNamedKey(status.id, keyId, { value });
											if (!err) setRenamingKey(null);
											return err;
										}}
										onSetActive={async (keyId) => {
											const err = await setActiveKey(status.id, keyId);
											if (!err) setOpenRow(null);
											return err;
										}}
										onDelete={async (keyId) => {
											const err = await removeNamedKey(status.id, keyId);
											if (!err) setOpenRow(null);
											return err;
										}}
										onCancelRename={() => setRenamingKey(null)}
									/>
								))}
								<button
									type="button"
									onClick={() => {
										setRenamingKey(null);
										setAddingEditors(editors => editors.some(p => p.envVar === status.id) ? editors : [...editors, { id: status.id, envVar: status.id, label: providerName }]);
										setAdding({ id: status.id, envVar: status.id, label: providerName });
									}}
									className="flex items-center gap-1 text-[10px] text-primary underline-offset-2 hover:underline"
								>
									<span>+ Add key</span>
								</button>
							</div>
						</>
					) : (
						<KeyTableRow
							key={status.id}
							label={providerName}
							docsUrl={status.info?.docsUrl}
							status={status}
							expanded={openRow === status.id}
							onToggle={() => setOpenRow(openRow === status.id ? null : status.id)}
							onSave={async (v) => {
								const err = await saveKey(status.id, v);
								if (!err) setOpenRow(null);
								return err;
							}}
							onCancel={() => setOpenRow(null)}
							onDelete={() => deleteKey(status.id)}
							testid={`key-${status.id.toLowerCase()}`}
						/>
					)}
				</div>
			);
		})}
				{custom?.baseUrl && (
					<CustomEndpointRow
						status={custom}
						expanded={addingCustom}
						onToggle={() => { setOpenRow(row => isDictationEditor(row) ? null : row); setCustomEditorMounted(true); setAddingCustom((v) => !v); }}
					/>
				)}
				{customEditorMounted && (
					<div hidden={!addingCustom} inert={!addingCustom} style={{ display: addingCustom ? undefined : "none" }}>
					<CustomEndpointEditor
						active={addingCustom}
						revision0={custom?.revision ?? ""}
						authMode0={custom?.authMode ?? "keyless"}
						keySource0={custom?.keySource ?? "none"}
						keyReuseRequired0={custom?.keyReuseRequired ?? false}
						onReload={async () => { await reload(); discardCustomEditor(); }}
						baseUrl0={custom?.baseUrl ?? ""}
						keyPresent={custom?.keyPresent ?? false}
						models={custom?.models ?? []}
						overrides={custom?.overrides ?? {}}
						manualModels0={custom?.manualModels ?? []}
						onSaved={async () => {
							discardCustomEditor();
							await reload();
							notifySettingsSaved("keys");
						}}
						onPinsSaved={async () => {
							await reload();
							notifySettingsSaved("keys");
						}}
						onDelete={disconnectCustom}
						onCancel={discardCustomEditor}
					/>
					</div>
				)}
				{providers !== undefined && (
					<AddProviderRow
						addable={custom?.baseUrl ? addable : [...addable, CUSTOM_PROVIDER_INFO]}
						onPick={(p) => {
							setOpenRow(row => isDictationEditor(row) ? null : row);
							setAddError(null);
							if (p.id === CUSTOM_PROVIDER.id) {
								setAdding(null);
								setCustomEditorMounted(true);
								setAddingCustom(true);
							} else {
								setAddingCustom(false);
								setAddingEditors(editors => editors.some(provider => provider.id === p.id) ? editors : [...editors, p]);
								setAdding(p);
							}
						}}
					/>
				)}
				{addingEditors.map(provider => {
					const namedKeys = namedKeysCache[provider.envVar] ?? [];
					const hasNamedKeys = namedKeys.length > 0;
					return (
						<div key={provider.id} hidden={adding?.id !== provider.id} inert={adding?.id !== provider.id}
							style={{ display: adding?.id === provider.id ? undefined : "none" }}
							className="flex items-center gap-2 rounded-sm px-1 py-1.5" data-testid={`key-${provider.id}-editor`}>
							<span className="shrink-0 font-ui text-xs text-foreground">{provider.label}</span>
							{hasNamedKeys ? (
								<AddNamedKeyEditor
									envVar={provider.envVar}
									active={adding?.id === provider.id}
									onSave={(name, value) => void createNamedKey(provider.envVar, name, value)}
									onCancel={() => discardProviderEditor(provider.id)}
									error={addError}
								/>
							) : (
								<AddProviderEditor provider={provider} active={adding?.id === provider.id} onSave={(v) => void saveNewProvider(provider, v)} onCancel={() => discardProviderEditor(provider.id)} error={addError} />
							)}
						</div>
					);
				})}
				{unknownRows.length > 0 && <div data-testid="group-unknown-keys">
					{unknownRows.map((status) => <div key={status.id} data-testid={`unknown-${status.id}`} className="flex items-center justify-between gap-3 px-1 py-1.5 opacity-40">
						<span className="font-mono text-xs text-foreground">{status.id}</span>
						<span className="font-mono text-[11px] text-muted-foreground">{status.masked}</span>
					</div>)}
				</div>}
			</SettingsGroup>

			<SettingsGroup label="Subscriptions" testid="group-subscriptions">
				<SubscriptionConnections />
			</SettingsGroup>

			<SettingsGroup label="External CLI" testid="group-external-cli">
				<ClaudeCodeInstallationStatus />
			</SettingsGroup>

			<SettingsGroup label="Dictation" testid="group-dictation">
				<DictationEngineSetting />
				{DICTATION_KEY_ROWS.map(item => {
					const status = item.engine === "deepgram" ? deepgram : statuses.find(value => value.id === item.id) ?? { id: item.id, info: null, present: false, masked: null, source: "none" as const, shadowedByEnv: false };
					return <KeyTableRow key={item.row} visible={engine === item.engine}
						label={status.info?.label ?? item.label} docsUrl={status.info?.docsUrl} status={status}
						expanded={openRow === item.row} onToggle={() => toggleDictationEditor(item.row)}
						onSave={async value => { const err = await saveKey(item.id, value); if (!err) foldDictationEditor(item.row); return err; }}
						onCancel={() => foldDictationEditor(item.row)} onDelete={() => deleteKey(item.id)} testid={item.testid}
					/>;
				})}
				<CustomDictationSettings shown={engine === "custom"} expanded={openRow === CUSTOM_DICTATION_ROW}
					onToggle={() => toggleDictationEditor(CUSTOM_DICTATION_ROW)} onFold={() => foldDictationEditor(CUSTOM_DICTATION_ROW)} />
				{engine === "parakeet" ? <ParakeetDictationSettings /> : engine != null && <>
					{engine === "groq" && <GroqDictationModelSetting />}
					<DictationLanguageSetting />
					{engine === "deepgram" && <p data-testid="dictation-setup-hint" className="px-1 text-[11px] leading-relaxed text-muted-foreground/70">
						Create a <a href="https://console.deepgram.com/" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">Deepgram API key</a> with the Member role or higher, then add it above.
					</p>}
					{(engine === "openai" || engine === "groq") && <p className="text-[11px] text-muted-foreground/70">Audio is sent to {engine === "openai" ? "OpenAI" : "Groq"} using your API key.</p>}
				</>}
			</SettingsGroup>
			<SettingsGroup label="Search" testid="group-search">
				{toolRows.filter(status => status.id !== "DEEPGRAM_API_KEY").map((status) => (
					<KeyTableRow
						key={status.id}
						label={status.info?.label ?? status.id}
						docsUrl={status.info?.docsUrl}
						status={status}
						expanded={openRow === status.id}
						onToggle={() => setOpenRow(openRow === status.id ? null : status.id)}
						onSave={async (v) => {
							const err = await saveKey(status.id, v);
							if (!err) setOpenRow(null);
							return err;
						}}
						onCancel={() => setOpenRow(null)}
						onDelete={() => deleteKey(status.id)}
						testid={`key-${status.id.toLowerCase()}`}
					/>
				))}
			</SettingsGroup>

		</div>
	);
}

/** One named key row within a provider's key set — shows name, masked value,
 *  active badge, rename input, and delete button. */
function NamedKeyRow({
	envVar,
	namedKey,
	isActive,
	onSaveName,
	onSaveValue,
	onSetActive,
	onDelete,
	onCancelRename,
}: {
	envVar: string;
	namedKey: NamedKey;
	isActive: boolean;
	onSaveName: (keyId: string, name: string) => Promise<string | null>;
	onSaveValue: (keyId: string, value: string) => Promise<string | null>;
	onSetActive: (keyId: string) => Promise<string | null>;
	onDelete: (keyId: string) => Promise<string | null>;
	onCancelRename: () => void;
}) {
	const [name, setName] = useState(namedKey.name);
	const [value, setValue] = useState("");
	const [renaming, setRenaming] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const inputRef = useRef<HTMLInputElement>(null);

	async function saveName() {
		if (!name.trim() || busy) return;
		setBusy(true);
		setError(null);
		const err = await onSaveName(namedKey.id, name.trim());
		if (err) setError(err);
		else { setRenaming(false); }
		setBusy(false);
	}

	async function saveValue() {
		if (!value.trim() || busy) return;
		setBusy(true);
		setError(null);
		const err = await onSaveValue(namedKey.id, value.trim());
		if (err) setError(err);
		setBusy(false);
	}

	async function remove() {
		if (busy) return;
		setBusy(true);
		setError(null);
		const err = await onDelete(namedKey.id);
		if (err) setError(err);
		setBusy(false);
	}

	const masked = namedKey.value ? `…${namedKey.value.slice(-4)} (${namedKey.value.trim().length} chars)` : "not set";

	return (
		<div data-testid={`named-key-${namedKey.id}`} className="flex items-center justify-between gap-3 rounded-sm px-1 py-1.5 border border-border/50">
			<div className="flex items-center gap-2 min-w-0 flex-1">
				{renaming ? (
					<input
						ref={inputRef}
						type="text"
						value={name}
						onChange={(e) => setName(e.target.value)}
						onKeyDown={(e) => { if (e.key === "Enter") void saveName(); }}
						placeholder="Name…"
						autoFocus
						className="h-6 min-w-0 flex-1 rounded-sm border border-border bg-background px-1 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-primary/50"
					/>
				) : (
					<span className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground">{namedKey.name}</span>
				)}
				{namedKey.active && <span className="text-[9px] bg-primary/10 text-primary-foreground px-1.5 py-0.5 rounded">active</span>}
			</div>
			<div className="flex items-center gap-1">
				{renaming ? (
					<>
						<button
							type="button"
							onClick={() => void saveName()}
							disabled={busy || !name.trim()}
							data-testid={`named-key-${namedKey.id}-save-name`}
							className="shrink-0 text-[10px] text-foreground underline-offset-2 hover:underline disabled:text-muted-foreground/40 disabled:no-underline"
						>
							Save
						</button>
						<button
							type="button"
							onClick={() => { setRenaming(false); onCancelRename(); }}
							disabled={busy}
							data-testid={`named-key-${namedKey.id}-cancel-name`}
							className="shrink-0 text-[10px] text-muted-foreground/70 underline-offset-2 hover:text-foreground hover:underline"
						>
							Cancel
						</button>
					</>
				) : (
					<>
						{namedKey.active ? (
							<button
								type="button"
								onClick={() => setRenaming(true)}
								disabled={busy}
								data-testid={`named-key-${namedKey.id}-rename`}
								className="shrink-0 text-[10px] text-primary underline-offset-2 hover:underline"
							>
								Rename
							</button>
						) : (
							<button
								type="button"
								onClick={() => { const result = setActiveNamedKey(envVar, namedKey.id); if (!result.ok) setError(result.error); }}
								disabled={busy}
								data-testid={`named-key-${namedKey.id}-activate`}
								className="shrink-0 text-[10px] text-foreground underline-offset-2 hover:underline disabled:text-muted-foreground/40 disabled:no-underline"
							>
								Use
							</button>
						)}
						<button
							type="button"
							onClick={() => setValue("")}
							disabled={busy || !namedKey.value}
							data-testid={`named-key-${namedKey.id}-edit-value`}
							className="shrink-0 text-[10px] text-primary underline-offset-2 hover:underline disabled:text-muted-foreground/40 disabled:no-underline"
						>
							Edit value
						</button>
						<button
							type="button"
							onClick={() => void remove()}
							disabled={busy}
							data-testid={`named-key-${namedKey.id}-delete`}
							className="shrink-0 text-[10px] text-muted-foreground/70 underline-offset-2 hover:text-error hover:underline"
						>
							Delete
						</button>
					</>
				)}
			</div>
			{renaming ? (
				<div className="flex items-center gap-1">
					<span className="text-[10px] text-muted-foreground">{masked}</span>
				</div>
			) : (
				<span className="text-[10px] text-muted-foreground">{masked}</span>
			)}
			{!renaming && value && (
				<div className="flex items-center gap-1">
					<input
						type="text"
						value={value}
						onChange={(e) => setValue(e.target.value)}
						placeholder="New key value…"
						className="h-6 min-w-0 rounded-sm border border-border bg-background px-1 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-primary/50"
					/>
					<button
						type="button"
						onClick={() => void saveValue()}
						disabled={busy || !value.trim()}
						data-testid={`named-key-${namedKey.id}-save-value`}
						className="shrink-0 text-[10px] text-foreground underline-offset-2 hover:underline disabled:text-muted-foreground/40 disabled:no-underline"
					>
						Save
					</button>
					<button
						type="button"
						onClick={() => setValue("")}
						disabled={busy}
						data-testid={`named-key-${namedKey.id}-cancel-value`}
						className="shrink-0 text-[10px] text-muted-foreground/70 underline-offset-2 hover:text-foreground hover:underline"
					>
						Cancel
					</button>
				</div>
			)}
			{error && (
				<p role="alert" className="text-[10px] text-error">
					{error}
				</p>
			)}
		</div>
	);
}

/** The paste field for a provider chosen in the Add dropdown — rendered
 *  beneath the Add row until saved or cancelled. */
function AddProviderEditor({
	provider,
	active,
	onSave,
	onCancel,
	error,
}: {
	provider: ProviderKeyInfo;
	active: boolean;
	onSave: (value: string) => void;
	onCancel: () => void;
	error: string | null;
}) {
	const [value, setValue] = useState("");
	const inputRef = useRef<HTMLInputElement>(null);
	const interactions = useInteractionLayers();
	useEffect(() => {
		if (active && isInteractionScopeEligible(inputRef.current, interactions)) inputRef.current?.focus();
	}, [active, interactions]);
	return (
		<>
			<input
				ref={inputRef}
				type="text"
				value={value}
				onChange={(e) => setValue(e.target.value)}
				onKeyDown={(e) => {
					if (e.key === "Enter" && value.trim()) onSave(value);
				}}
				placeholder="Paste key…"
				aria-label={`${provider.label} key`}
				data-testid={`key-${provider.id}-input`}
				autoFocus={active}
				className="h-7 min-w-0 flex-1 rounded-sm border border-border bg-background px-1.5 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/50"
			/>
			<button
				type="button"
				onClick={() => value.trim() && onSave(value)}
				disabled={!value.trim()}
				data-testid={`key-${provider.id}-save`}
				className="shrink-0 text-xs text-foreground underline-offset-2 hover:underline disabled:text-muted-foreground/40 disabled:no-underline"
			>
				Save
			</button>
			<button
				type="button"
				onClick={onCancel}
				data-testid={`key-${provider.id}-cancel`}
				className="shrink-0 text-xs text-muted-foreground/70 underline-offset-2 hover:text-foreground hover:underline"
			>
				Cancel
			</button>
			{error && (
				<p role="alert" className="w-full pl-0 text-xs text-error" data-testid={`key-${provider.id}-error`}>
					{error}
				</p>
			)}
		</>
	);
}

/** Paste field for adding a new named key to a provider that already has
 *  named keys. */
function AddNamedKeyEditor({
	envVar,
	active,
	onSave,
	onCancel,
	error,
}: {
	envVar: string;
	active: boolean;
	onSave: (name: string, value: string) => void;
	onCancel: () => void;
	error: string | null;
}) {
	const [name, setName] = useState("");
	const [value, setValue] = useState("");
	const inputRef = useRef<HTMLInputElement>(null);
	const interactions = useInteractionLayers();
	useEffect(() => {
		if (active && isInteractionScopeEligible(inputRef.current, interactions)) inputRef.current?.focus();
	}, [active, interactions]);
	return (
		<>
			<input
				ref={inputRef}
				type="text"
				value={name}
				onChange={(e) => setName(e.target.value)}
				placeholder="Name (e.g. Work key)…"
				aria-label="Named key name"
				data-testid={`named-key-${envVar}-name-input`}
				autoFocus={active}
				className="h-6 min-w-0 flex-1 rounded-sm border border-border bg-background px-1 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-primary/50"
			/>
			<input
				type="text"
				value={value}
				onChange={(e) => setValue(e.target.value)}
				onKeyDown={(e) => { if (e.key === "Enter" && value.trim()) onSave(name, value); }}
				placeholder="Paste key…"
				aria-label="Named key value"
				data-testid={`named-key-${envVar}-value-input`}
				className="h-6 min-w-0 flex-1 rounded-sm border border-border bg-background px-1 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-primary/50"
			/>
			<button
				type="button"
				onClick={() => name.trim() && value.trim() && onSave(name.trim(), value.trim())}
				disabled={!name.trim() || !value.trim()}
				data-testid={`named-key-${envVar}-save`}
				className="shrink-0 text-xs text-foreground underline-offset-2 hover:underline disabled:text-muted-foreground/40 disabled:no-underline"
			>
				Save
			</button>
			<button
				type="button"
				onClick={onCancel}
				data-testid={`named-key-${envVar}-cancel`}
				className="shrink-0 text-xs text-muted-foreground/70 underline-offset-2 hover:text-foreground hover:underline"
			>
				Cancel
			</button>
			{error && (
				<p role="alert" className="w-full pl-0 text-xs text-error" data-testid={`named-key-${envVar}-error`}>
					{error}
				</p>
			)}
		</>
	);
}

/** One donor editor for first setup and Settings; setup omits offline pin and
 * disconnect controls, while authentication/revisions/manual IDs stay identical. */
export function CustomEndpointSetup({ onSaved }: { onSaved: () => void | Promise<void> }) {
	const [status, setStatus] = useState<CustomStatus | null>(null);
	const [error, setError] = useState(false);
	async function reload() {
		try { setStatus(await readCustomStatus()); setError(false); }
		catch { setError(true); }
	}
	useEffect(() => { void reload(); }, []);
	if (!status || error) return <div className="text-xs">{error ? "Unable to load custom configuration." : "Loading custom configuration…"}{error && <button onClick={() => void reload()}>Retry</button>}</div>;
	return <CustomEndpointEditor key={status.revision} setup revision0={status.revision} authMode0={status.authMode} keySource0={status.keySource} keyReuseRequired0={status.keyReuseRequired} baseUrl0={status.baseUrl} keyPresent={status.keyPresent} models={status.models} overrides={status.overrides} manualModels0={status.manualModels} onSaved={onSaved} onPinsSaved={reload} onReload={reload} onCancel={reload} />;
}

/** The custom endpoint's status row (shown once configured); clicking re-opens the editor. */
function CustomEndpointRow({
	status,
	expanded,
	onToggle,
}: {
	status: CustomStatus;
	expanded: boolean;
	onToggle: () => void;
}) {
	const count = status.models.length;
	const line = `${status.baseUrl} · ${count} model${count === 1 ? "" : "s"} · ${status.authMode === "keyless" ? "keyless" : status.keyPresent ? "API key" : "API key missing"}`;
	return (
		<div data-testid="custom-endpoint-row">
			<button
				type="button"
				data-testid="custom-endpoint-row-btn"
				aria-expanded={expanded}
				onClick={onToggle}
				className="flex w-full items-center justify-between gap-3 rounded-sm px-1 py-1.5 text-left cursor-pointer transition-colors hover:bg-accent/50"
			>
				<span className="font-ui text-xs text-foreground">Custom endpoint</span>
				<span data-testid="custom-endpoint-status" className="max-w-[60%] truncate font-mono text-[11px] text-muted-foreground">
					{line}
				</span>
			</button>
		</div>
	);
}

/** A pin row's raw input state — "" means "no pin": the endpoint's own value,
 *  then the compiled default, decides. `reasoning` is tri-state. */
interface PinDraft {
	context: string;
	maxTokens: string;
	reasoning: "" | "on" | "off";
}

const pinDraft = (pin: CustomModelOverride | undefined): PinDraft => ({
	context: pin?.context === undefined ? "" : String(pin.context),
	maxTokens: pin?.maxTokens === undefined ? "" : String(pin.maxTokens),
	reasoning: pin?.reasoning === undefined ? "" : pin.reasoning ? "on" : "off",
});

/** One draft row per discovered model, seeded from the stored pins. */
function draftsFor(
	models: readonly CustomModel[],
	overrides: Record<string, CustomModelOverride>,
): Record<string, PinDraft> {
	return Object.fromEntries(models.map((m) => [m.id, pinDraft(overrides[m.id])]));
}

/** Drafts → the PATCH payload (replace-whole): a blank field sends nothing and
 *  a fully blank model is absent — which IS the un-pin. */
function pinsPayload(drafts: Record<string, PinDraft>): Record<string, CustomModelOverride> {
	const out: Record<string, CustomModelOverride> = {};
	for (const [id, d] of Object.entries(drafts)) {
		const pin: CustomModelOverride = {};
		if (d.context.trim()) pin.context = Number(d.context);
		if (d.maxTokens.trim()) pin.maxTokens = Number(d.maxTokens);
		if (d.reasoning !== "") pin.reasoning = d.reasoning === "on";
		if (Object.keys(pin).length) Object.defineProperty(out, id, { value: pin, enumerable: true });
	}
	return out;
}

/** testids must survive ids carrying slashes, colons, dots. */
const pinTestid = (prefix: string, id: string) => `${prefix}-${id.replace(/[^a-z0-9-]/gi, "_")}`;

/** The custom endpoint's connect editor: base URL + key → POST /api/custom-provider
 *  (validate + discover + register), and the per-model limits form → PATCH (pins,
 *  no probe, so it works with the local server switched off). Image capability is
 *  detected automatically. */
function CustomEndpointEditor({
	setup = false,
	active = true,
	revision0, authMode0, keySource0, keyReuseRequired0, onReload,
	baseUrl0,
	keyPresent: initialKeyPresent,
	models,
	overrides,
	manualModels0,
	onSaved,
	onPinsSaved,
	onCancel,
	onDelete,
}: {
	setup?: boolean;
	active?: boolean;
	revision0: string;
	authMode0: "keyless" | "apiKey";
	keySource0: "env" | "file" | "none";
	keyReuseRequired0: boolean;
	onReload: () => void | Promise<void>;
	baseUrl0: string;
	keyPresent: boolean;
	/** The discovered models — one limits row each. */
	models: readonly CustomModel[];
	/** Their stored user pins. */
	overrides: Record<string, CustomModelOverride>;
	manualModels0: readonly string[];
	onSaved: () => void | Promise<void>;
	/** Pins saved — the editor stays open (a form, not a connect). */
	onPinsSaved: () => void | Promise<void>;
	onCancel: () => void;
	onDelete?: (revision: string) => Promise<string | null>;
}) {
	const baseUrlRef = useRef<HTMLInputElement>(null);
	const interactions = useOptionalInteractionLayers();
	useEffect(() => {
		if (active && isInteractionScopeEligible(baseUrlRef.current, interactions)) baseUrlRef.current?.focus();
	}, [active, interactions]);
	const [revision, setRevision] = useState(revision0);
	const [authMode, setAuthMode] = useState(authMode0);
	const [keySource, setKeySource] = useState(keySource0);
	const [keyPresent, setKeyPresent] = useState(initialKeyPresent);
	const [keyReuseRequired, setKeyReuseRequired] = useState(keyReuseRequired0);
	const [authLoading, setAuthLoading] = useState(false);
	const [reuseKey, setReuseKey] = useState(false);
	useEffect(() => {
		if (authMode !== "apiKey") return;
		let cancelled = false;
		setAuthLoading(true);
		readCustomStatus(true).then((status) => {
			if (cancelled) return;
			setKeySource(status.keySource);
			setKeyPresent(status.keyPresent);
			setKeyReuseRequired(status.keyReuseRequired);
			if (status.keySource === "env") setKey("");
		}).catch(() => { if (!cancelled) setError("Unable to inspect effective key. Reload configuration and retry."); })
			.finally(() => { if (!cancelled) setAuthLoading(false); });
		return () => { cancelled = true; };
	}, [authMode]);
	const [baseUrl, setBaseUrl] = useState(baseUrl0);
	const [key, setKey] = useState("");
	const [keyTouched, setKeyTouched] = useState(false);
	const [manualModels, setManualModels] = useState(manualModels0.join(", "));
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	// The limits form: edited drafts over the stored pins, plus the last saved
	// payload as the dirty baseline (the server's echo is what gets stored).
	const [drafts, setDrafts] = useState<Record<string, PinDraft>>(() => draftsFor(models, overrides));
	const [baseline, setBaseline] = useState(() => JSON.stringify(pinsPayload(draftsFor(models, overrides))));
	const [pinsBusy, setPinsBusy] = useState(false);
	const [pinsError, setPinsError] = useState<string | null>(null);
	const changedTarget = normalizeBaseUrl(baseUrl) !== normalizeBaseUrl(baseUrl0);
	const canConnect = Boolean(baseUrl.trim()) && (authMode === "keyless" || (!authLoading && ((Boolean(key.trim()) && keySource !== "env") || (keyPresent && (!(changedTarget || keyReuseRequired) || reuseKey)))));

	const draftOf = (m: CustomModel): PinDraft => drafts[m.id] ?? pinDraft(overrides[m.id]);
	const setDraft = (m: CustomModel, patch: Partial<PinDraft>) =>
		setDrafts((prev) => ({ ...prev, [m.id]: { ...draftOf(m), ...patch } }));
	const current = Object.fromEntries(models.map((m) => [m.id, draftOf(m)])) as Record<string, PinDraft>;
	const dirty = JSON.stringify(pinsPayload(current)) !== baseline;

	async function savePins() {
		if (pinsBusy || busy || !dirty) return;
		setPinsBusy(true);
		setPinsError(null);
		const res = await fetch("/api/custom-provider", {
			method: "PATCH",
			headers: { "content-type": "application/json", "if-match": revision },
			body: JSON.stringify({ overrides: pinsPayload(current) }),
		}).catch(() => null);
		if (!res || !res.ok) {
			const b = (await res?.json().catch(() => ({}))) as { error?: string } | undefined;
			setPinsError(res ? (b?.error ?? `Save failed (${res.status})`) : "Save failed. Check your connection.");
			setPinsBusy(false);
			return;
		}
		setRevision(res.headers.get("etag") ?? revision);
		// The server's stored map is the truth — echo it back.
		const body = (await res.json().catch(() => null)) as { overrides?: Record<string, CustomModelOverride> } | null;
		const next = draftsFor(models, body?.overrides ?? pinsPayload(current));
		setDrafts(next);
		setBaseline(JSON.stringify(pinsPayload(next)));
		await onPinsSaved();
		setPinsBusy(false);
	}

	async function save() {
		if (busy || pinsBusy || !canConnect) return;
		setBusy(true);
		setError(null);
		const res = await fetch("/api/custom-provider", {
			method: "POST",
			headers: { "content-type": "application/json", "if-match": revision },
			body: JSON.stringify({ baseUrl, authMode, reuseKey, manualModels, ...(authMode === "apiKey" && keyTouched && key.trim() && keySource !== "env" ? { key } : {}) }),
		}).catch(() => null);
		if (!res || !res.ok) {
			const b = (await res?.json().catch(() => ({}))) as { error?: string } | undefined;
			setError(res ? (b?.error ?? `Connect failed (${res.status})`) : "Connect failed. Check your connection.");
			setBusy(false);
			return;
		}
		await onSaved();
		setBusy(false);
	}

	return (
		<div data-testid="custom-endpoint-editor" className="flex flex-col gap-2 rounded-sm px-1 py-1.5">
			<div className="flex items-center gap-2">
				<span className="shrink-0 font-ui text-xs text-foreground">Custom endpoint</span>
				<input
					ref={baseUrlRef}
					type="text"
					value={baseUrl}
					onChange={(e) => setBaseUrl(e.target.value)}
					placeholder="Base URL, e.g. http://localhost:11434/v1"
					aria-label="Custom endpoint base URL"
					data-testid="custom-baseurl-input"
					disabled={busy}
					autoFocus={active}
					className="h-7 min-w-0 flex-1 rounded-sm border border-border bg-background px-1.5 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/50"
				/>
			</div>
			<input
				type="text"
				value={manualModels}
				onChange={(e) => setManualModels(e.target.value)}
				placeholder="Model IDs, comma-separated — optional, needed when the endpoint has no /models list"
				aria-label="Custom endpoint model IDs"
				data-testid="custom-models-input"
				disabled={busy}
				className="h-7 min-w-0 rounded-sm border border-border bg-background px-1.5 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/50"
			/>
			<label className="flex items-center gap-2 text-xs">Authentication
				<select aria-label="Custom endpoint authentication" data-testid="custom-auth-mode" value={authMode} disabled={busy || pinsBusy} onChange={(e) => { setAuthMode(e.target.value as "keyless" | "apiKey"); setReuseKey(false); }}>
					<option value="keyless">Keyless</option><option value="apiKey">API key</option>
				</select>
			</label>
			{authMode === "apiKey" && keySource === "env" && <p className="text-[11px] text-muted-foreground" data-testid="custom-env-owned">Environment supplies the effective key. Change the environment to replace it.</p>}
			{authMode === "apiKey" && keyPresent && (changedTarget || keyReuseRequired) && <label className="text-[11px]"><input type="checkbox" data-testid="custom-reuse-key" checked={reuseKey} onChange={(e) => setReuseKey(e.target.checked)} /> Allow reuse of the effective existing key for this URL</label>}
			<div className="flex items-center gap-2">
				{authMode === "apiKey" && <input
					type="password"
					value={key}
					onChange={(e) => {
						setKey(e.target.value);
						setKeyTouched(true);
					}}
					placeholder={keyPresent ? "Leave blank to keep effective key" : "API key"}
					aria-label="Custom endpoint API key"
					data-testid="custom-key-input"
					disabled={busy || pinsBusy || keySource === "env"}
					className="h-7 min-w-0 flex-1 rounded-sm border border-border bg-background px-1.5 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/50"
				/>}
				<button
					type="button"
					onClick={() => void save()}
					disabled={busy || pinsBusy || !canConnect}
					data-testid="custom-save"
					className="shrink-0 text-xs text-foreground underline-offset-2 hover:underline disabled:text-muted-foreground/40 disabled:no-underline"
				>
					{busy ? "Connecting…" : "Connect"}
				</button>
				<button
					type="button"
					onClick={onCancel}
					disabled={busy}
					data-testid="custom-cancel"
					className="shrink-0 text-xs text-muted-foreground/70 underline-offset-2 hover:text-foreground hover:underline"
				>
					Cancel
				</button>
				{/* Disconnect rides beside Connect, exactly the stored-key rows' Delete:
				    quiet text, one click, no confirm — and only once there IS an
				    endpoint (a fresh add has nothing to delete). */}
				{onDelete && baseUrl0.trim() && (
					<button
						type="button"
						onClick={async () => { setBusy(true); const err = await onDelete(revision); if (err) setError(err); setBusy(false); }}
						disabled={busy || pinsBusy}
						data-testid="custom-delete"
						className="shrink-0 text-xs text-muted-foreground/70 underline-offset-2 hover:text-error hover:underline"
					>
						Disconnect
					</button>
				)}
			</div>
			{!setup && models.length > 0 && (
				<div className="flex flex-col gap-1" data-testid="custom-pins">
					<div className="flex max-h-56 flex-col gap-1 overflow-y-auto pr-1">
						{models.map((m) => {
							const d = draftOf(m);
							return (
								<div key={m.id} className="flex items-center gap-2" data-testid={pinTestid("custom-pin-row", m.id)}>
									<span className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground" title={m.id}>
										{m.id}
										<span className="block text-[10px] text-muted-foreground">Context: {d.context.trim() ? "user pin" : m.context ? `reported ${m.context}` : `fallback ${CUSTOM_MODEL_DEFAULT_CONTEXT_WINDOW}`} · Output: {d.maxTokens.trim() ? "user pin" : m.maxTokens ? `reported ${m.maxTokens}` : `fallback ${CUSTOM_MODEL_DEFAULT_MAX_TOKENS}`}</span>
									</span>
									<input
										type="text"
										inputMode="numeric"
										value={d.context}
										onChange={(e) => setDraft(m, { context: e.target.value })}
										placeholder={String(m.context ?? CUSTOM_MODEL_DEFAULT_CONTEXT_WINDOW)}
										aria-label={`${m.id} context window in tokens`}
										data-testid={pinTestid("custom-pin-context", m.id)}
										disabled={pinsBusy}
										className="h-7 w-20 shrink-0 rounded-sm border border-border bg-background px-1.5 text-right font-mono text-[11px] text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/50"
									/>
									<input
										type="text"
										inputMode="numeric"
										value={d.maxTokens}
										onChange={(e) => setDraft(m, { maxTokens: e.target.value })}
										placeholder={String(m.maxTokens ?? CUSTOM_MODEL_DEFAULT_MAX_TOKENS)}
										aria-label={`${m.id} max output tokens`}
										data-testid={pinTestid("custom-pin-maxtokens", m.id)}
										disabled={pinsBusy}
										className="h-7 w-20 shrink-0 rounded-sm border border-border bg-background px-1.5 text-right font-mono text-[11px] text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/50"
									/>
									<select
										value={d.reasoning}
										onChange={(e) => setDraft(m, { reasoning: e.target.value as PinDraft["reasoning"] })}
										aria-label={`${m.id} reasoning effort support`}
										data-testid={pinTestid("custom-pin-reasoning", m.id)}
										disabled={pinsBusy}
										className="h-7 shrink-0 rounded-sm border border-border bg-background px-1 font-ui text-[11px] text-foreground outline-none focus:border-muted-foreground/50"
									>
										<option value="">Reasoning effort: Use reported</option>
										<option value="on">Reasoning effort: Supported</option>
										<option value="off">Reasoning effort: Not supported</option>
									</select>
								</div>
							);
						})}
					</div>
					<div className="flex items-center gap-2">
						{pinsError && (
							<p role="alert" data-testid="custom-pins-error" className="text-[11px] text-error">
								{pinsError}
							</p>
						)}
						<button
							type="button"
							onClick={() => void savePins()}
							disabled={pinsBusy || !dirty}
							data-testid="custom-pins-save"
							className="ml-auto shrink-0 text-xs text-foreground underline-offset-2 hover:underline disabled:text-muted-foreground/40 disabled:no-underline"
						>
							{pinsBusy ? "Saving…" : "Save limits"}
						</button>
					</div>
				</div>
			)}
			<div className="flex flex-col gap-1 text-[11px] text-muted-foreground" data-testid="custom-help">
				{!setup && models.length > 0 && <p data-testid="custom-budget-help">Budget pins do not resize backend context. Blank uses reported limits, then fallback (8192 context / 4096 output). Custom pricing is unknown.</p>}
				<p data-testid="custom-reasoning-help">Reasoning support is a capability declaration. The effort picker’s Off may not disable a custom backend’s default thinking.</p>
			</div>
			{(error || pinsError) && <button type="button" data-testid="custom-reload" onClick={() => void onReload()} className="text-left text-xs underline">Reload configuration</button>}
			{error && (
				<p role="alert" data-testid="custom-error" className="text-xs text-error">
					{error}
				</p>
			)}
		</div>
	);
}
