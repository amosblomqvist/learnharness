"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
	AUTH_KEYS,
	CUSTOM_MODEL_DEFAULT_CONTEXT_WINDOW,
	CUSTOM_MODEL_DEFAULT_MAX_TOKENS,
	CUSTOM_PROVIDER,
	normalizeBaseUrl,
	pluralForm,
	type AuthKeyStatus,
	type AuthProviderInfo,
	type CustomModel,
	type CustomModelOverride,
	type DictationEngineId,
} from "@/src/core";
import { useAppLocale, useT } from "@/components/i18n";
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
	const t = useT();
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
				{search ? t("settings.providers.addSearchProvider") : t("settings.providers.addProvider")}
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
	const t = useT();
	const [keys, setKeys] = useState<KeysResponse | null>(null);
	const [loadFailed, setLoadFailed] = useState(false);
	const [openRow, setOpenRow] = useState<string | null>(null);
	const [pendingProviders, setPendingProviders] = useState<ProviderKeyInfo[]>([]);
	const [custom, setCustom] = useState<CustomStatus | null>(null);
	const [customFailed, setCustomFailed] = useState(false);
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
		const error = await changeAuthKey(id, value, t);
		if (error) return error;
		await reload();
		announceKeys();
		return null;
	}
	const discardCustomEditor = () => { foldRow(CUSTOM_ROW); setCustomEditorMounted(false); };
	async function refreshCustom() { await reload(); announceKeys(); }
	async function disconnectCustom(revision: string): Promise<string | null> {
		const res = await fetch("/api/custom-provider", { method: "DELETE", headers: { "content-type": "application/json", "if-match": revision }, body: JSON.stringify({}) }).catch(() => null);
		if (!res?.ok) return res ? ((await res.json().catch(() => ({}))).error ?? t("settings.providers.disconnectFailed")) : t("settings.providers.disconnectFailedConnection");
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
		<SettingsGroup label={t("settings.providers.groups.subscriptions")} testid="group-subscriptions"><SubscriptionConnections /></SettingsGroup>
		<SettingsGroup label={t("settings.providers.groups.externalCli")} testid="group-external-cli">
			<ClaudeCodeInstallationStatus onReadyChange={onClaudeReady} />
			<AntigravityInstallationStatus />
		</SettingsGroup>
		<SettingsGroup label={t("settings.providers.groups.modelApiKeys")} testid="group-provider-keys">
			{loadFailed ? <p role="alert" className="text-xs text-error">{t("settings.providers.loadFailed")} <button type="button" className="underline" onClick={() => void reload()}>{t("settings.providers.retry")}</button></p>
				: !keys && <p role="status" className="text-xs text-muted-foreground">{t("settings.providers.loadingKeys")}</p>}
			{modelRows.map(status => renderKey(status, providerKeyLabel(status.id, keys?.providers) ?? status.info?.label ?? status.id,
				providerRows.includes(status) || openRow === status.id))}
			{custom?.baseUrl && <CustomEndpointRow status={custom} expanded={customOpen}
				onToggle={() => { setCustomEditorMounted(true); if (customOpen) foldRow(CUSTOM_ROW); else setOpenRow(CUSTOM_ROW); }} />}
			{customEditorMounted && <div hidden={!customOpen} inert={!customOpen} className={customOpen ? undefined : "hidden"}>
				{custom ? <CustomEndpointEditor active={customOpen} revision0={custom.revision} authMode0={custom.authMode}
					keySource0={custom.keySource} keyReuseRequired0={custom.keyReuseRequired}
					baseUrl0={custom.baseUrl} keyPresent={custom.keyPresent} models={custom.models}
					overrides={custom.overrides} manualModels0={custom.manualModels}
					onReload={async () => { await reload(); discardCustomEditor(); }}
					onSaved={async () => { await refreshCustom(); discardCustomEditor(); }} onPinsSaved={refreshCustom}
					onDelete={disconnectCustom} onCancel={discardCustomEditor} /> : <div className="flex flex-wrap gap-2 text-xs">
					{customFailed ? <p role="alert">{t("settings.providers.unableToLoadCustom")} <button type="button" className="underline" onClick={() => void reload()}>{t("settings.providers.retry")}</button></p>
						: <p role="status">{t("settings.providers.loadingCustom")}</p>}
					<button type="button" className="underline" onClick={discardCustomEditor}>{t("settings.providers.cancel")}</button>
				</div>}
			</div>}
			{keys?.providers && <AddProviderMenu addable={custom?.baseUrl ? addable : [...addable, CUSTOM_PROVIDER_INFO]} onPick={provider => {
				if (provider.id === CUSTOM_PROVIDER.id) { setCustomEditorMounted(true); setOpenRow(CUSTOM_ROW); }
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
			<SettingsGroup label={t("settings.providers.groups.search")} testid="group-search">
				{keys && searchRows.map(status => renderKey(status, status.info?.label ?? status.id, status.present || openRow === status.id))}
				{keys && searchAddable.length > 0 && <AddProviderMenu search addable={searchAddable.map(status => ({
					id: status.id, envVar: status.id, label: status.info?.label ?? status.id,
				}))} onPick={provider => setOpenRow(provider.envVar)} />}
			</SettingsGroup>
		</>}
	</div>;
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
	const t = useT();
	const locale = useAppLocale();
	const count = status.models.length;
	const modelsText = t(`settings.providers.models.${pluralForm(locale, count)}`, { count });
	const authText = status.authMode === "keyless"
		? t("settings.providers.customStatusKeyless")
		: status.keyPresent ? t("settings.providers.customStatusApiKey") : t("settings.providers.customStatusApiKeyMissing");
	const line = `${status.baseUrl} · ${modelsText} · ${authText}`;
	return (
		<div data-testid="custom-endpoint-row">
			<button
				type="button"
				data-testid="custom-endpoint-row-btn"
				aria-expanded={expanded}
				onClick={onToggle}
				className="flex w-full items-center justify-between gap-3 rounded-sm px-1 py-1.5 text-left cursor-pointer transition-colors hover:bg-accent/50"
			>
				<span className="font-ui text-xs text-foreground">{t("settings.providers.customEndpoint")}</span>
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
	const t = useT();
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
		}).catch(() => { if (!cancelled) setError(t("settings.providers.unableToInspectKey")); })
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
			setPinsError(res ? (b?.error ?? t("settings.providers.saveFailedStatus", { status: res.status })) : t("settings.providers.saveFailedConnection"));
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
			setError(res ? (b?.error ?? t("settings.providers.connectFailedStatus", { status: res.status })) : t("settings.providers.connectFailedConnection"));
			setBusy(false);
			return;
		}
		await onSaved();
		setBusy(false);
	}

	return (
		<div data-testid="custom-endpoint-editor" className="flex flex-col gap-2 rounded-sm px-1 py-1.5">
			<div className="flex items-center gap-2">
				<span className="shrink-0 font-ui text-xs text-foreground">{t("settings.providers.customEndpoint")}</span>
				<input
					ref={baseUrlRef}
					type="text"
					value={baseUrl}
					onChange={(e) => setBaseUrl(e.target.value)}
					placeholder={t("settings.providers.baseUrlPlaceholder")}
					aria-label={t("settings.providers.baseUrlAria")}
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
				placeholder={t("settings.providers.modelIdsPlaceholder")}
				aria-label={t("settings.providers.modelIdsAria")}
				data-testid="custom-models-input"
				disabled={busy}
				className="h-7 min-w-0 rounded-sm border border-border bg-background px-1.5 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/50"
			/>
			<div className="flex items-center gap-2 text-xs">{t("settings.providers.authentication")}
				<ThinSelect ariaLabel={t("settings.providers.authenticationAria")} testid="custom-auth-mode" value={authMode} disabled={busy || pinsBusy}
					options={[{ value: "keyless", label: t("settings.providers.keyless") }, { value: "apiKey", label: t("settings.providers.apiKey") }]}
					onChange={value => { setAuthMode(value); setReuseKey(false); }} />
			</div>
			{authMode === "apiKey" && keySource === "env" && <p className="text-[11px] text-muted-foreground" data-testid="custom-env-owned">{t("settings.providers.envOwnedHint")}</p>}
			{authMode === "apiKey" && keyPresent && (changedTarget || keyReuseRequired) && <label className="text-[11px]"><input type="checkbox" data-testid="custom-reuse-key" checked={reuseKey} onChange={(e) => setReuseKey(e.target.checked)} />{t("settings.providers.allowReuse")}</label>}
			<div className="flex items-center gap-2">
				{authMode === "apiKey" && keySource !== "env" && <input
					type="password"
					value={key}
					onChange={(e) => {
						setKey(e.target.value);
						setKeyTouched(true);
					}}
					placeholder={keyPresent ? t("settings.providers.leaveBlankKeepKey") : t("settings.providers.pasteKey")}
					aria-label={t("settings.providers.customApiKeyAria")}
					data-testid="custom-key-input"
					disabled={busy || pinsBusy}
					className="h-7 min-w-0 flex-1 rounded-sm border border-border bg-background px-1.5 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/50"
				/>}
				<button
					type="button"
					onClick={() => void save()}
					disabled={busy || pinsBusy || !canConnect}
					data-testid="custom-save"
					className="shrink-0 text-xs text-foreground underline-offset-2 hover:underline disabled:text-muted-foreground/40 disabled:no-underline"
				>
					{busy ? t("settings.providers.connecting") : t("settings.providers.connect")}
				</button>
				<button
					type="button"
					onClick={onCancel}
					disabled={busy}
					data-testid="custom-cancel"
					className="shrink-0 text-xs text-muted-foreground/70 underline-offset-2 hover:text-foreground hover:underline"
				>
					{t("settings.providers.cancel")}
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
						{t("settings.providers.disconnect")}
					</button>
				)}
			</div>
			{models.length > 0 && (
				<div className="flex flex-col gap-1" data-testid="custom-pins">
					<div className="flex max-h-56 flex-col gap-1 overflow-y-auto pr-1">
						{models.map((m) => {
							const d = draftOf(m);
							return (
								<div key={m.id} className="flex items-center gap-2" data-testid={pinTestid("custom-pin-row", m.id)}>
									<span className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground" title={m.id}>
										{m.id}
										<span className="block text-[10px] text-muted-foreground">{t("settings.providers.contextLabel")}{d.context.trim() ? t("settings.providers.userPin") : m.context ? t("settings.providers.reportedValue", { value: m.context }) : t("settings.providers.fallbackValue", { value: CUSTOM_MODEL_DEFAULT_CONTEXT_WINDOW })}{t("settings.providers.outputLabel")}{d.maxTokens.trim() ? t("settings.providers.userPin") : m.maxTokens ? t("settings.providers.reportedValue", { value: m.maxTokens }) : t("settings.providers.fallbackValue", { value: CUSTOM_MODEL_DEFAULT_MAX_TOKENS })}</span>
									</span>
									<input
										type="text"
										inputMode="numeric"
										value={d.context}
										onChange={(e) => setDraft(m, { context: e.target.value })}
										placeholder={String(m.context ?? CUSTOM_MODEL_DEFAULT_CONTEXT_WINDOW)}
										aria-label={t("settings.providers.contextAria", { id: m.id })}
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
										aria-label={t("settings.providers.maxOutputAria", { id: m.id })}
										data-testid={pinTestid("custom-pin-maxtokens", m.id)}
										disabled={pinsBusy}
										className="h-7 w-20 shrink-0 rounded-sm border border-border bg-background px-1.5 text-right font-mono text-[11px] text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/50"
									/>
									<ThinSelect value={d.reasoning} onChange={reasoning => setDraft(m, { reasoning })}
										ariaLabel={t("settings.providers.reasoningAria", { id: m.id })} testid={pinTestid("custom-pin-reasoning", m.id)} disabled={pinsBusy}
										options={[{ value: "", label: t("settings.providers.reasoningUseReported") }, { value: "on", label: t("settings.providers.reasoningSupported") }, { value: "off", label: t("settings.providers.reasoningNotSupported") }]} />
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
							{pinsBusy ? t("settings.providers.savingLimits") : t("settings.providers.saveLimits")}
						</button>
					</div>
				</div>
			)}
			<div className="flex flex-col gap-1 text-[11px] text-muted-foreground" data-testid="custom-help">
				{models.length > 0 && <p data-testid="custom-budget-help">{t("settings.providers.budgetHelp")}</p>}
				<p data-testid="custom-reasoning-help">{t("settings.providers.reasoningHelp")}</p>
			</div>
			{(error || pinsError) && <button type="button" data-testid="custom-reload" onClick={() => void onReload()} className="text-left text-xs underline">{t("settings.providers.reloadConfiguration")}</button>}
			{error && (
				<p role="alert" data-testid="custom-error" className="text-xs text-error">
					{error}
				</p>
			)}
		</div>
	);
}
