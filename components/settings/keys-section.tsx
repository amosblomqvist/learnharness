"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
	AUTH_KEYS,
	CUSTOM_MODEL_DEFAULT_CONTEXT_WINDOW,
	CUSTOM_MODEL_DEFAULT_MAX_TOKENS,
	CUSTOM_PROVIDER,
	normalizeBaseUrl,
	parseThinkingLevels,
	THINKING_LEVELS,
	type AuthKeyStatus,
	type AuthProviderInfo,
	type CustomModel,
	type CustomModelOverride,
	type DictationEngineId,
} from "@/src/core";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { Button } from "@/components/ui/button";
import { SettingsGroup, ThinSelect } from "./controls.tsx";
import { SubscriptionConnections } from "./subscription-connections.tsx";
import { ClaudeCodeInstallationStatus } from "./claude-code-status.tsx";
import { AntigravityInstallationStatus } from "./antigravity-status.tsx";
import { ProviderMenuList } from "./model-menu.tsx";
import { useInteractionLayer, useInteractionLayers, useOptionalInteractionLayers } from "@/components/interaction-layers";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";
import { MenuShell } from "@/components/menu-shell";
import { notifySettingsSaved, useSettingsSaved } from "@/components/settings-signal";
import { useDictationLanguage } from "@/components/dictation-preference";
import { DictationGroup, dictationEditorTrigger, dictationKeyForRow, dictationRowForEngine, isDictationEditor } from "./dictation-group";
import { changeAuthKey, KeyTableRow } from "./key-table-row";

/** One pi-ai provider with plain API-key auth (the Platform seam —
 *  derived from pi-ai's own env-key table; no drift possible). */
export type ProviderKeyInfo = AuthProviderInfo;

interface KeysResponse {
	keys: AuthKeyStatus[];
	providers?: ProviderKeyInfo[];
}

/** One custom endpoint's non-secret status (GET /api/custom-provider). */
interface CustomEndpointStatus {
	id: string;
	/** What the learner calls it. */
	name: string;
	baseUrl: string;
	authMode: "keyless" | "apiKey";
	keySource: "env" | "file" | "none";
	keyPresent: boolean;
	keyReuseRequired: boolean;
	models: CustomModel[];
	/** User pins by model id (context / max output / thinking). */
	overrides: Record<string, CustomModelOverride>;
	manualModels: string[];
}

/** Every stored endpoint, plus the record's revision and its cap. */
interface CustomStatus {
	endpoints: CustomEndpointStatus[];
	revision: string;
	limit: number;
}

const CUSTOM_ENDPOINT_FALLBACK_LIMIT = 20;

async function readCustomStatus(inspectKey = false): Promise<CustomStatus> {
	const response = await fetch(`/api/custom-provider${inspectKey ? "?authMode=apiKey" : ""}`);
	if (!response.ok) throw new Error("Unable to load custom configuration.");
	const body = (await response.json()) as Partial<CustomStatus>;
	return {
		endpoints: (body.endpoints ?? []).map((e) => ({
			id: e.id ?? "",
			name: e.name ?? "Custom endpoint",
			baseUrl: e.baseUrl ?? "",
			authMode: e.authMode === "apiKey" ? "apiKey" : "keyless",
			keySource: e.keySource ?? "none",
			keyPresent: Boolean(e.keyPresent),
			keyReuseRequired: Boolean(e.keyReuseRequired),
			models: e.models ?? [],
			overrides: e.overrides ?? {},
			manualModels: e.manualModels ?? [],
		})),
		revision: body.revision ?? response.headers.get("etag") ?? "",
		limit: body.limit ?? CUSTOM_ENDPOINT_FALLBACK_LIMIT,
	};
}

/** The curated tools group, pinned by id (the catalog owns the copy;
 *  these ids are the contract). Derived from the catalog (search wave,
 *  2026-09-20: the Google CSE pair retired, Tavily + Brave joined) — the
 *  section can never drift from core/auth-keys.ts again. */
const TOOL_IDS = AUTH_KEYS.map((k) => k.id) as readonly string[];

/** The custom endpoint's synthetic Add-provider entry (offered only while unconfigured). */
const CUSTOM_PROVIDER_INFO: ProviderKeyInfo = {
	id: CUSTOM_PROVIDER.id,
	envVar: CUSTOM_PROVIDER.envVar,
	label: CUSTOM_PROVIDER.label,
};

const emptyKey = (id: string): AuthKeyStatus => ({
	id, info: AUTH_KEYS.find(key => key.id === id) ?? null,
	present: false, masked: null, source: "none", shadowedByEnv: false,
});

/** The classification driving the table groups. Pure — exported for
 *  tests. OpenRouter is un-pinned (wave-5 owner ruling): no synthesis,
 *  no special row — it rides the same provider classification. */
export function classifyKeys(
	statuses: readonly AuthKeyStatus[],
	providers: readonly ProviderKeyInfo[] | undefined,
): {
	/** Stored provider keys (env or file), in GET order. */
	providerRows: AuthKeyStatus[];
	/** Curated tool statuses, including absent keys for the Add menu. */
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
		toolRows: TOOL_IDS.map((id) => byId.get(id) ?? emptyKey(id)),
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

/** Shared Add menu for model and search providers. */
function AddProviderMenu({ addable, onPick, search = false }: {
	addable: ProviderKeyInfo[];
	onPick: (p: ProviderKeyInfo) => void;
	search?: boolean;
}) {
	const testid = search ? "add-search-provider" : "add-provider";
	const menuTestid = `${testid}-menu`;
	const [open, setOpen] = useState(false);
	const anchorRef = useRef<HTMLButtonElement>(null);
	const interactions = useInteractionLayers();
	function close(restoreFocus: boolean) {
		setOpen(false);
		if (restoreFocus && interactions.isPopupOrigin(anchorRef.current)) anchorRef.current!.focus();
	}

	useEffect(() => {
		if (!open) return;
		const onPointerDown = (e: PointerEvent) => {
			const popup = interactions.getTopLayer();
			if (!popup || popup.anchorRef?.current !== anchorRef.current || !interactions.isElementEligible(popup.rootRef.current)) return;
			const target = e.target as Node;
			if (anchorRef.current?.contains(target)) return;
			if (popup.rootRef.current?.contains(target)) return;
			if (target instanceof Element && target.closest('[role="dialog"]')) setOpen(false);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [open, interactions]);

	return (
		<div className="relative self-start">
			<Button ref={anchorRef} type="button" size="xs" variant="outline" aria-expanded={open} data-testid={testid}
				onClick={() => setOpen(v => !v)} className="font-ui">
				{search ? "+ Add a search provider" : "+ Add a provider"}
			</Button>
			{open && (
				<MenuShell
					anchorRef={anchorRef}
					testid={menuTestid}
					onClose={reason => { close(reason === "escape"); return "closed"; }}
					onTab={() => close(true)}
					preferredSide="down" align="left" fitViewport
					menuClass="flex w-72 max-w-[calc(100vw-1rem)] flex-col rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
				>
					{/* Close on pick (owner, fix wave): a chosen provider ends
					    the dropdown — the paste row is the next step. */}
					<ProviderMenuList
						providers={addable}
						onPick={(p) => {
							close(true);
							onPick(p);
						}}
					/>
				</MenuShell>
			)}
		</div>
	);
}

export function KeysSection({ initialRow, navigationRequest }: { initialRow?: string; navigationRequest?: number }) {
	const { selectedEngine, load } = useDictationLanguage();
	useEffect(() => { void load(true).catch(() => {}); }, [load]);
	return <ProviderSections initialRow={initialRow} navigationRequest={navigationRequest} engine={selectedEngine} />;
}

const CUSTOM_ROW = "custom-endpoint";
const keyTestid = (id: string) => `key-${id.toLowerCase()}`;

/** Setup and Settings render the same first three groups. Only Settings
 * adds Dictation and Search, including their deep links. */
export function ProviderSections({ setup, engine, initialRow, navigationRequest, onClaudeReady }: {
	setup?: boolean;
	engine?: DictationEngineId | null;
	initialRow?: string;
	navigationRequest?: number;
	onClaudeReady?: (ready: boolean) => void;
}) {
	const [keys, setKeys] = useState<KeysResponse | null>(null);
	const [loadFailed, setLoadFailed] = useState(false);
	const [openRow, setOpenRow] = useState<string | null>(null);
	const [pendingProviders, setPendingProviders] = useState<ProviderKeyInfo[]>([]);
	/** Every custom endpoint's status, plus which one is being edited. */
	const [custom, setCustom] = useState<CustomStatus | null>(null);
	const [customFailed, setCustomFailed] = useState(false);
	/** The endpoint whose connect editor is open ("" while adding a new one). */
	const [customTarget, setCustomTarget] = useState<string | null>(null);
	/** What the MOUNTED editor edits ("__new__" = an endpoint being added).
	 *  Separate from customTarget so folding with Escape keeps its drafts. */
	const [customEditorId, setCustomEditorId] = useState("__new__");
	const [customEditorMounted, setCustomEditorMounted] = useState(false);
	const editorScopeRef = useRef<HTMLDivElement>(null);
	const returnTo = useRef<string[] | null>(null);
	const announcing = useRef(false);
	const readSequence = useRef(0);
	const interactions = useInteractionLayers();
	const { providerRows, toolRows, unknownRows, addable } = classifyKeys(keys?.keys ?? [], keys?.providers);
	const searchRows = toolRows.filter(status => status.id !== "DEEPGRAM_API_KEY");
	const customOpen = openRow === CUSTOM_ROW;
	const dictationOpen = isDictationEditor(openRow) && openRow === dictationRowForEngine(engine);
	const openKeyId = dictationKeyForRow(openRow) ?? openRow;
	const canFold = customOpen || (!!keys && openRow !== null &&
		(dictationOpen || providerRows.some(row => row.id === openRow) || pendingProviders.some(p => p.envVar === openRow) ||
		 (!setup && searchRows.some(row => row.id === openRow))) &&
		!keys.keys.some(status => status.id === openKeyId && status.source === "env"));

	function focusWasLost() {
		const active = document.activeElement;
		return active === document.body || active === interactions.getActiveModal()?.rootRef.current;
	}
	function foldRow(row: string) {
		if (row === openRow && (focusWasLost() || editorScopeRef.current?.contains(document.activeElement))) {
			returnTo.current = row === CUSTOM_ROW ? ["custom-endpoint-row-btn", "add-provider"]
				: isDictationEditor(row) ? [dictationEditorTrigger(row)]
				: [`${keyTestid(row)}-field`, searchRows.some(key => key.id === row) ? "add-search-provider" : "add-provider"];
		}
		if (row === CUSTOM_ROW) setCustomTarget(null);
		setOpenRow(current => current === row ? null : current);
	}
	useInteractionLayer({
		kind: "view", rootRef: editorScopeRef, enabled: canFold,
		onClose: () => { if (openRow) foldRow(openRow); return "closed"; },
	});
	useLayoutEffect(() => {
		if (openRow !== null || !returnTo.current) return;
		const targets = returnTo.current;
		returnTo.current = null;
		// Radix may fall back to the modal root before a removed row's write
		// finishes. Never move focus away from a control the learner chose.
		const active = document.activeElement;
		if (active !== document.body && active !== interactions.getActiveModal()?.rootRef.current) return;
		for (const testid of targets) {
			const target = editorScopeRef.current?.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
			if (isInteractionScopeEligible(target ?? null, interactions)) { target!.focus(); break; }
		}
	}, [openRow, interactions]);
	useEffect(() => {
		if (isDictationEditor(openRow) && engine !== undefined && !dictationOpen) setOpenRow(null);
	}, [openRow, engine, dictationOpen]);

	const reload = useCallback(async () => {
		const request = ++readSequence.current;
		const credentials = fetch("/api/keys").then(async response => {
			const body = await response.json() as KeysResponse;
			if (!response.ok || !Array.isArray(body.keys)) throw new Error("Keys unavailable");
			if (request === readSequence.current) { setKeys(body); setLoadFailed(false); }
		}).catch(() => { if (request === readSequence.current) setLoadFailed(true); });
		// An unavailable custom endpoint status cannot blank the other rows.
		const customStatus = readCustomStatus().then(status => {
			if (request === readSequence.current) { setCustom(status); setCustomFailed(false); }
		}).catch(() => { if (request === readSequence.current) setCustomFailed(true); });
		await Promise.all([credentials, customStatus]);
	}, []);
	useEffect(() => { void reload(); return () => { readSequence.current++; }; }, [reload]);
	useSettingsSaved(section => { if (section === "keys" && !announcing.current) void reload(); });
	function announceKeys() {
		announcing.current = true;
		try { notifySettingsSaved("keys"); } finally { announcing.current = false; }
	}

	const keysLoaded = keys !== null;
	useEffect(() => {
		if (!keysLoaded || !initialRow) return;
		if (initialRow === "dictation") {
			setOpenRow(null);
			editorScopeRef.current?.querySelector('[data-testid="group-dictation"]')?.scrollIntoView?.({ block: "nearest" });
		} else setOpenRow(initialRow);
	}, [initialRow, navigationRequest, keysLoaded]);

	async function saveKey(id: string, value?: string): Promise<string | null> {
		const error = await changeAuthKey(id, value);
		if (error) return error;
		await reload();
		announceKeys();
		return null;
	}
	function toggleCustomEndpoint(id: string) {
		setCustomEditorMounted(true);
		if (customTarget === id) {
			setCustomTarget(null);
			foldRow(CUSTOM_ROW);
		} else {
			setCustomEditorId(id);
			setCustomTarget(id);
			setOpenRow(CUSTOM_ROW);
		}
	}
	const discardCustomEditor = () => { setCustomTarget(null); foldRow(CUSTOM_ROW); setCustomEditorMounted(false); };
	async function refreshCustom() { await reload(); announceKeys(); }
	/** Forget ONE custom endpoint (config + key server-side), same rhythm as
	 *  deleteKey: fire, re-read, broadcast so the catalog narrows everywhere. */
	async function disconnectCustom(id: string, revision: string): Promise<string | null> {
		const res = await fetch("/api/custom-provider", { method: "DELETE", headers: { "content-type": "application/json", "if-match": revision }, body: JSON.stringify({ id }) }).catch(() => null);
		if (!res?.ok) return res ? ((await res.json().catch(() => ({}))).error ?? "Disconnect failed.") : "Disconnect failed. Check your connection.";
		await refreshCustom();
		discardCustomEditor();
		return null;
	}
	function renderKey(status: AuthKeyStatus, label: string, visible = true) {
		return <KeyTableRow key={status.id} status={status} label={label} visible={visible} docsUrl={status.info?.docsUrl} discardOnCancel={!status.present}
			hint={status.id === "DEEPSEEK_SEARCH_API_KEY" ? status.info?.description : undefined}
			expanded={openRow === status.id} onToggle={() => setOpenRow(status.id)} onCancel={() => foldRow(status.id)}
			onSave={value => saveKey(status.id, value)} onDelete={() => saveKey(status.id)} testid={keyTestid(status.id)} />;
	}
	const modelRows = [...providerRows, ...pendingProviders.filter(p => !providerRows.some(row => row.id === p.envVar)).map(p => emptyKey(p.envVar))];
	const searchAddable = searchRows.filter(status => !status.present && status.source !== "env");

	return <div ref={editorScopeRef} className="contents">
		<SettingsGroup label="Subscriptions" testid="group-subscriptions"><SubscriptionConnections /></SettingsGroup>
		<SettingsGroup label="External CLI" testid="group-external-cli">
			<ClaudeCodeInstallationStatus onReadyChange={onClaudeReady} />
			<AntigravityInstallationStatus />
		</SettingsGroup>
		<SettingsGroup label="Model API keys" testid="group-provider-keys">
			{loadFailed ? <p role="alert" className="text-xs text-error">Could not load keys. <button type="button" className="underline" onClick={() => void reload()}>Retry</button></p>
				: !keys && <p role="status" className="text-xs text-muted-foreground">Loading keys…</p>}
			{modelRows.map(status => renderKey(status, providerKeyLabel(status.id, keys?.providers) ?? status.info?.label ?? status.id,
				providerRows.includes(status) || openRow === status.id))}
			{custom?.endpoints.map((endpoint) => (
				<CustomEndpointRow
					key={endpoint.id}
					status={endpoint}
					expanded={customTarget === endpoint.id}
					onToggle={() => toggleCustomEndpoint(endpoint.id)}
				/>
			))}
			{customEditorMounted && <div hidden={customTarget === null} inert={customTarget === null} className={customTarget === null ? "hidden" : undefined}>
				{custom ? (() => {
					const editing = custom.endpoints.find((e) => e.id === customEditorId);
					return <CustomEndpointEditor
						key={customEditorId}
						id0={editing?.id ?? ""}
						name0={editing?.name ?? ""}
						active={customTarget !== null}
						revision0={custom.revision}
						authMode0={editing?.authMode ?? "keyless"}
						keySource0={editing?.keySource ?? "none"}
						keyReuseRequired0={editing?.keyReuseRequired ?? false}
						baseUrl0={editing?.baseUrl ?? ""}
						keyPresent={editing?.keyPresent ?? false}
						models={editing?.models ?? []}
						overrides={editing?.overrides ?? {}}
						manualModels0={editing?.manualModels ?? []}
						onReload={async () => { await reload(); discardCustomEditor(); }}
						onSaved={async () => { await refreshCustom(); discardCustomEditor(); }} onPinsSaved={refreshCustom}
						onDelete={editing ? (rev) => disconnectCustom(editing.id, rev) : undefined}
						onCancel={discardCustomEditor} />;
				})() : <div className="flex flex-wrap gap-2 text-xs">
					{customFailed ? <p role="alert">Could not load custom configuration. <button type="button" className="underline" onClick={() => void reload()}>Retry</button></p>
						: <p role="status">Loading custom configuration…</p>}
					<button type="button" className="underline" onClick={discardCustomEditor}>Cancel</button>
				</div>}
			</div>}
			{keys?.providers && <AddProviderMenu addable={[...addable, ...(custom && custom.endpoints.length >= custom.limit ? [] : [CUSTOM_PROVIDER_INFO])]} onPick={provider => {
				if (provider.id === CUSTOM_PROVIDER.id) {
					setCustomEditorMounted(true);
					setCustomEditorId("__new__");
					setCustomTarget("");
					setOpenRow(CUSTOM_ROW);
				}
				else {
					setPendingProviders(previous => previous.some(p => p.envVar === provider.envVar) ? previous : [...previous, provider]);
					setOpenRow(provider.envVar);
				}
			}} />}
			{unknownRows.length > 0 && <div data-testid="group-unknown-keys">
				{unknownRows.map(status => <KeyTableRow key={status.id} label={status.id} status={status} testid={`unknown-${status.id}`} />)}
			</div>}
		</SettingsGroup>
		{!setup && <>
			<DictationGroup engine={engine} statuses={keys?.keys ?? null} openRow={openRow}
				toggleEditor={row => openRow === row ? foldRow(row) : setOpenRow(row)} foldEditor={foldRow} saveKey={saveKey} deleteKey={saveKey} />
			<SettingsGroup label="Search" testid="group-search">
				{keys && searchRows.map(status => renderKey(status, status.info?.label ?? status.id, status.present || openRow === status.id))}
				{keys && searchAddable.length > 0 && <AddProviderMenu search addable={searchAddable.map(status => ({
					id: status.id, envVar: status.id, label: status.info?.label ?? status.id,
				}))} onPick={provider => setOpenRow(provider.envVar)} />}
			</SettingsGroup>
		</>}
	</div>;
}

/** One custom endpoint's status row (shown once configured); clicking re-opens
 *  the editor. The name is what tells two of them apart. */
function CustomEndpointRow({
	status,
	expanded,
	onToggle,
}: {
	status: CustomEndpointStatus;
	expanded: boolean;
	onToggle: () => void;
}) {
	const count = status.models.length;
	const line = `${status.baseUrl} · ${count} model${count === 1 ? "" : "s"} · ${status.authMode === "keyless" ? "keyless" : status.keyPresent ? "API key" : "API key missing"}`;
	return (
		<div data-testid="custom-endpoint-row" data-endpoint-id={status.id}>
			<button
				type="button"
				data-testid="custom-endpoint-row-btn"
				aria-expanded={expanded}
				onClick={onToggle}
				className="flex w-full items-center justify-between gap-3 rounded-sm px-1 py-1.5 text-left cursor-pointer transition-colors hover:bg-accent/50"
			>
				<span data-testid="custom-endpoint-name" className="font-ui text-xs text-foreground">{status.name}</span>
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
	/** Empty = no pin. */
	thinkingLevels: readonly ThinkingLevel[];
}

const pinDraft = (pin: CustomModelOverride | undefined): PinDraft => ({
	context: pin?.context === undefined ? "" : String(pin.context),
	maxTokens: pin?.maxTokens === undefined ? "" : String(pin.maxTokens),
	reasoning: pin?.reasoning === undefined ? "" : pin.reasoning ? "on" : "off",
	thinkingLevels: pin?.thinkingLevels ?? [],
});

/** The levels in effect without a pin. Off counts only when it sends "none". */
function reportedLevels(model: CustomModel, reasoning: PinDraft["reasoning"]): ThinkingLevel[] {
	if (!model.reasoning && reasoning !== "on") return [];
	const levels = model.thinkingLevels ?? ["minimal", "low", "medium", "high"];
	return model.canTurnOff ? ["off", ...levels] : [...levels];
}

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
		if (d.thinkingLevels.length) pin.thinkingLevels = [...d.thinkingLevels];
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
	active = true,
	id0,
	name0,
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
	active?: boolean;
	/** The endpoint being edited; "" adds a new one. */
	id0: string;
	/** Its stored name — the learner's own word for it. */
	name0: string;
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
		// A new endpoint has no key to inspect yet; only a stored one does.
		if (!id0) { setAuthLoading(false); return; }
		readCustomStatus(true).then((status) => {
			if (cancelled) return;
			const mine = status.endpoints.find((e) => e.id === id0);
			setKeySource(mine?.keySource ?? "none");
			setKeyPresent(Boolean(mine?.keyPresent));
			setKeyReuseRequired(Boolean(mine?.keyReuseRequired));
			if (mine?.keySource === "env") setKey("");
		}).catch(() => { if (!cancelled) setError("Unable to inspect effective key. Reload configuration and retry."); })
			.finally(() => { if (!cancelled) setAuthLoading(false); });
		return () => { cancelled = true; };
	}, [authMode, id0]);
	const [name, setName] = useState(name0);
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
	// Only the name changed: nothing to re-probe, nothing to re-authorize.
	const renameOnly = Boolean(id0)
		&& name.trim() !== name0.trim()
		&& normalizeBaseUrl(baseUrl) === normalizeBaseUrl(baseUrl0)
		&& authMode === authMode0
		&& !(keyTouched && key.trim())
		&& manualModels.trim() === manualModels0.join(", ").trim();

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
			body: JSON.stringify({ id: id0, overrides: pinsPayload(current) }),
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
		if (busy || pinsBusy || (!renameOnly && !canConnect)) return;
		setBusy(true);
		setError(null);
		const res = await fetch("/api/custom-provider", {
			method: "POST",
			headers: { "content-type": "application/json", "if-match": revision },
			body: JSON.stringify(renameOnly
				? { id: id0, name }
				: { id: id0, name, baseUrl, authMode, reuseKey, manualModels, ...(authMode === "apiKey" && keyTouched && key.trim() && keySource !== "env" ? { key } : {}) }),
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
				<input
					type="text"
					value={name}
					onChange={(e) => setName(e.target.value)}
					placeholder="Name"
					aria-label="Custom endpoint name"
					data-testid="custom-name-input"
					disabled={busy}
					className="h-7 w-28 shrink-0 rounded-sm border border-border bg-background px-1.5 font-ui text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/50"
				/>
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
			<div className="flex items-center gap-2 text-xs">Authentication
				<ThinSelect ariaLabel="Custom endpoint authentication" testid="custom-auth-mode" value={authMode} disabled={busy || pinsBusy}
					options={[{ value: "keyless", label: "Keyless" }, { value: "apiKey", label: "API key" }]}
					onChange={value => { setAuthMode(value); setReuseKey(false); }} />
			</div>
			{authMode === "apiKey" && keySource === "env" && <p className="text-[11px] text-muted-foreground" data-testid="custom-env-owned">Environment supplies the effective key. Change the environment to replace it.</p>}
			{authMode === "apiKey" && keyPresent && (changedTarget || keyReuseRequired) && <label className="text-[11px]"><input type="checkbox" data-testid="custom-reuse-key" checked={reuseKey} onChange={(e) => setReuseKey(e.target.checked)} /> Allow reuse of the effective existing key for this URL</label>}
			<div className="flex items-center gap-2">
				{authMode === "apiKey" && keySource !== "env" && <input
					type="password"
					value={key}
					onChange={(e) => {
						setKey(e.target.value);
						setKeyTouched(true);
					}}
					placeholder={keyPresent ? "••••••••" : "Paste key…"}
					aria-label="Custom endpoint API key"
					data-testid="custom-key-input"
					disabled={busy || pinsBusy}
					className="h-7 min-w-0 flex-1 rounded-sm border border-border bg-background px-1.5 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/50"
				/>}
				<button
					type="button"
					onClick={() => void save()}
					disabled={busy || pinsBusy || (!renameOnly && !canConnect)}
					data-testid="custom-save"
					className="shrink-0 text-xs text-foreground underline-offset-2 hover:underline disabled:text-muted-foreground/40 disabled:no-underline"
				>
					{busy ? (renameOnly ? "Saving…" : "Connecting…") : renameOnly ? "Save name" : "Connect"}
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
			{models.length > 0 && (
				<div className="flex flex-col gap-1" data-testid="custom-pins">
					<div className="flex max-h-56 flex-col gap-2.5 overflow-y-auto pr-1">
						{models.map((m) => {
							const d = draftOf(m);
							const pinned = d.thinkingLevels.length > 0;
							const levels = pinned ? d.thinkingLevels : reportedLevels(m, d.reasoning);
							return (
								<div key={m.id} className="flex flex-col gap-1" data-testid={pinTestid("custom-pin-row", m.id)}>
								<div className="flex items-center gap-2">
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
									<ThinSelect value={d.reasoning} onChange={reasoning => setDraft(m, { reasoning })}
										ariaLabel={`${m.id} reasoning effort support`} testid={pinTestid("custom-pin-reasoning", m.id)} disabled={pinsBusy}
										options={[{ value: "", label: "Reasoning effort: Use reported" }, { value: "on", label: "Reasoning effort: Supported" }, { value: "off", label: "Reasoning effort: Not supported" }]} />
								</div>
								{d.reasoning !== "off" && <div role="group" aria-label={`${m.id} effort levels`} className="flex flex-wrap items-center gap-1 text-[10px] text-muted-foreground">
									<span className="mr-1">Levels: {pinned ? "user pin" : m.thinkingLevels ? "reported" : "not reported"}</span>
									{THINKING_LEVELS.map((level) => {
										const on = levels.includes(level);
										return (
											<button key={level} type="button" aria-pressed={on} disabled={pinsBusy}
												data-testid={pinTestid(`custom-pin-level-${level}`, m.id)}
												onClick={() => setDraft(m, { thinkingLevels: parseThinkingLevels(on ? levels.filter((l) => l !== level) : [...levels, level]) })}
												className={`rounded-sm border px-1.5 py-0.5 font-mono transition-colors hover:border-muted-foreground/50 ${on ? "border-muted-foreground/50 bg-muted text-foreground" : "border-border text-muted-foreground/60"}`}>
												{level}
											</button>
										);
									})}
									{pinned && <button type="button" disabled={pinsBusy} data-testid={pinTestid("custom-pin-levels-reset", m.id)}
										onClick={() => setDraft(m, { thinkingLevels: [] })}
										className="ml-1 underline-offset-2 hover:text-foreground hover:underline">Use reported</button>}
								</div>}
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
				{models.length > 0 && <p data-testid="custom-budget-help">Budget pins do not resize backend context. Blank uses reported limits, then fallback (8192 context / 4096 output). Custom pricing is unknown.</p>}
				<p data-testid="custom-reasoning-help">Pick only levels your server accepts. For standard OpenAI-compatible servers, pick off only if the server accepts “none”. Pi keeps known hosts’ own thinking controls. Off may not disable a custom backend’s default thinking.</p>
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
