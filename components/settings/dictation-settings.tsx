"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { DICTATION_ENGINES, GROQ_DICTATION_MODELS, TINYASR_LANGUAGES, isDictationEngineId, isGroqDictationModel, normalizeBaseUrl, tinyAsrModelId, tinyAsrPack, type LocalSttStatus } from "@/src/core";
import { DictationLanguageSetting } from "@/components/dictation-language";
import { useDictationLanguage } from "@/components/dictation-preference";
import { useDictationActive } from "@/components/dictation-state";
import { SettingsMenuTrigger, SettingsRow } from "./controls";
import { MenuShell } from "@/components/menu-shell";
import { useInteractionLayers, useOptionalInteractionLayers } from "@/components/interaction-layers";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";

/** Small fixed catalog, using the same shell and keyboard behavior as the
 * other settings menus. No search box needed for two or five choices. */
function DictationChoiceMenu({ label, selected, choices, placeholder, testid, disabled, onPick, focusRef }: {
	label: string;
	selected: string;
	choices: readonly { id: string; label: string }[];
	placeholder: string;
	testid: string;
	disabled: boolean;
	onPick: (id: string) => void;
	focusRef?: RefObject<HTMLButtonElement | null>;
}) {
	const [open, setOpen] = useState(false);
	const ownTriggerRef = useRef<HTMLButtonElement>(null);
	const triggerRef = focusRef ?? ownTriggerRef;
	const interactions = useInteractionLayers();
	useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
	useEffect(() => {
		if (!open) return;
		const dismiss = (event: PointerEvent) => {
			const popup = interactions.getTopLayer();
			if (popup?.kind !== "popup" || popup.anchorRef?.current !== triggerRef.current || !interactions.isElementEligible(popup.rootRef.current)) return;
			const target = event.target;
			if (!(target instanceof Element)) return;
			if (!triggerRef.current?.contains(target) && !popup.rootRef.current?.contains(target)) setOpen(false);
		};
		document.addEventListener("pointerdown", dismiss);
		return () => document.removeEventListener("pointerdown", dismiss);
	}, [open, interactions]);
	return <>
		<SettingsMenuTrigger ref={triggerRef} value={choices.find(choice => choice.id === selected)?.label ?? placeholder}
			aria-label={label} aria-expanded={open && !disabled} data-testid={testid} disabled={disabled}
			className="min-w-20 max-w-[65%]" onClick={() => setOpen(value => !value)} />
		{open && !disabled && <MenuShell anchorRef={triggerRef} testid={`${testid}-menu`} preferredSide="down"
			menuClass="flex w-64 max-w-[calc(100vw-1rem)] flex-col gap-0.5 rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
			onClose={reason => { setOpen(false); if (reason === "escape") triggerRef.current?.focus(); return "closed"; }}>
			{choices.map(choice => <button type="button" key={choice.id} data-testid={`${testid}-${choice.id}`}
				className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-card-foreground ${selected === choice.id ? "bg-muted/60" : ""}`}
				onClick={() => { setOpen(false); triggerRef.current?.focus(); onPick(choice.id); }}>
				<span>{choice.label}</span>{selected === choice.id && <span aria-hidden>✓</span>}
			</button>)}
		</MenuShell>}
	</>;
}

export function DictationEngineSetting({ focusRef }: { focusRef?: RefObject<HTMLButtonElement | null> } = {}) {
	const preference = useDictationLanguage();
	const active = useDictationActive();
	const selected = preference.selectedEngine ?? "";
	const placeholder = preference.section === undefined ? "Loading…" : preference.selectedEngine === undefined ? "Engine not confirmed" : "Choose an engine";
	const disabled = active || preference.saving || preference.section === undefined;
	return <>
		<SettingsRow label="Engine" dimmed={active} testid="row-dictation-engine">
			<DictationChoiceMenu label="Dictation engine" selected={selected} choices={DICTATION_ENGINES} placeholder={placeholder}
				testid="dictation-engine" disabled={disabled} focusRef={focusRef} onPick={value => {
					if (isDictationEngineId(value)) void preference.savePatch({ engine: value });
				}} />
		</SettingsRow>
		{preference.error && <p role="alert" className="text-xs text-destructive">{preference.error}</p>}
	</>;
}

export function GroqDictationModelSetting() {
	const preference = useDictationLanguage();
	const active = useDictationActive();
	return <SettingsRow label="Model" dimmed={active}>
		<DictationChoiceMenu label="Groq dictation model" selected={preference.section?.groqModel ?? GROQ_DICTATION_MODELS[0]}
			choices={GROQ_DICTATION_MODELS.map(model => ({ id: model, label: model }))} placeholder="Choose a model"
			testid="dictation-groq-model" disabled={active || preference.saving} onPick={value => {
				if (isGroqDictationModel(value)) void preference.savePatch({ groqModel: value });
			}} />
	</SettingsRow>;
}

const actionClass = "shrink-0 rounded-sm border border-border px-2 py-1 text-xs hover:border-muted-foreground disabled:opacity-40";
const inputClass = "min-w-0 w-48 max-w-[65%] rounded-sm border border-border bg-background px-2 py-1 text-xs";
function mb(bytes: number) { return `${Math.round(bytes / 1_000_000)} MB`; }

type ReadyListener = { onReadyChange?: (ready: boolean) => void };

/** Download, progress and removal of one on-device model. `query` names it
 * in the local speech API; key the component by it. */
function LocalModelSetting({ label, query = "", onReadyChange, children }: ReadyListener & { label: string; query?: string; children?: ReactNode }) {
	const active = useDictationActive();
	const [status, setStatus] = useState<LocalSttStatus | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	// Serialized polls and mutations: a delayed GET cannot overwrite an action.
	const generation = useRef(0);
	const mutating = useRef(false);
	const mounted = useRef(false);
	useEffect(() => {
		mounted.current = true;
		let cancelled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const poll = async () => {
			if (mutating.current) { timer = setTimeout(poll, 1000); return; }
			const gen = generation.current;
			try {
				const response = await fetch(`/api/stt/local${query}`);
				if (!response.ok) throw new Error("Could not check speech model");
				const next = await response.json() as LocalSttStatus;
				if (!cancelled && gen === generation.current) { setStatus(next); setError(null); }
			} catch {
				if (!cancelled && gen === generation.current) setError("Could not check speech model");
			} finally { if (!cancelled) timer = setTimeout(poll, 1000); }
		};
		void poll();
		return () => { mounted.current = false; cancelled = true; clearTimeout(timer); };
	}, [query]);
	async function action(method: "POST" | "DELETE") {
		if (mutating.current) return;
		mutating.current = true;
		const gen = ++generation.current;
		setBusy(true); setError(null);
		try {
			const response = await fetch(`/api/stt/local/model${query}`, { method });
			if (!response.ok) throw new Error("Could not change speech model");
			const next = await response.json() as LocalSttStatus;
			if (mounted.current && gen === generation.current) setStatus(next);
		} catch (error) {
			if (mounted.current) setError(error instanceof Error ? error.message : "Could not change speech model");
		} finally {
			mutating.current = false;
			if (mounted.current) setBusy(false);
		}
	}
	const model = status?.model;
	const ready = model?.state === "ready" && !busy && !error;
	useEffect(() => { onReadyChange?.(ready); }, [onReadyChange, ready]);
	useEffect(() => () => { onReadyChange?.(false); }, [onReadyChange]);
	return <>
		<SettingsRow label={label} hint={model?.state === "downloading" ? `Downloading ${mb(model.receivedBytes)} of ${mb(model.totalBytes)}…` : model?.state === "ready" ? `Ready · ${mb(model.totalBytes)}` : model ? `Download · ${mb(model.totalBytes)}` : "Checking model…"}>
			{model && <button type="button" disabled={active || busy} className={actionClass} onClick={() => void action(model.state === "missing" ? "POST" : "DELETE")}>
				{model.state === "missing" ? "Download" : model.state === "downloading" ? "Cancel" : "Remove"}
			</button>}
		</SettingsRow>
		{model?.state === "downloading" && <progress aria-label="Speech model download" className="h-1 w-full" max={model.totalBytes} value={model.receivedBytes} />}
		{children}
		<p className="text-[11px] text-muted-foreground/70">Audio is processed on the machine running LearnHarness, without a cloud transcription service.</p>
		{(error || (model?.state === "missing" && model.error)) && <p role="alert" className="text-xs text-destructive">{error || (model?.state === "missing" && model.error)}</p>}
	</>;
}

export function ParakeetDictationSettings({ onReadyChange }: ReadyListener) {
	return <LocalModelSetting label="Parakeet TDT 0.6B v3" onReadyChange={onReadyChange}>
		<SettingsRow label="Dictation language" hint="25 European languages"><span className="text-xs text-muted-foreground">Automatic</span></SettingsRow>
	</LocalModelSetting>;
}

/** Nothing downloads until the learner picks a language and presses Download. */
export function TinyAsrDictationSettings({ onReadyChange }: ReadyListener) {
	const { language } = useDictationLanguage();
	const pack = language && tinyAsrPack(language);
	const query = pack && `?model=${tinyAsrModelId(pack)}`;
	return <>
		<DictationLanguageSetting />
		{pack ? <LocalModelSetting key={query} query={query} onReadyChange={onReadyChange}
			label={TINYASR_LANGUAGES.filter(({ code }) => pack.languages.includes(code)).map((item) => item.label).join(", ")}>
			<p className="text-[11px] text-muted-foreground/70">TinyASR listens for the chosen language only. Speech in another language is left out.</p>
		</LocalModelSetting>
			: language && <p className="text-xs text-muted-foreground">Choose the language you speak to download its model.</p>}
	</>;
}

export function CustomDictationSettings({ shown, expanded, onToggle, onFold }: {
	shown: boolean;
	expanded: boolean;
	onToggle: () => void;
	onFold: () => void;
}) {
	const preference = useDictationLanguage();
	const active = useDictationActive();
	const interactions = useOptionalInteractionLayers();
	const triggerRef = useRef<HTMLButtonElement>(null);
	const urlRef = useRef<HTMLInputElement>(null);
	const editing = shown && expanded;
	useEffect(() => {
		if (editing && isInteractionScopeEligible(urlRef.current, interactions)) urlRef.current?.focus();
	}, [editing, interactions]);
	const savedUrl = preference.section?.customBaseUrl ?? "";
	const savedModel = preference.section?.customModel ?? "";
	const [url, setUrl] = useState(savedUrl);
	const [model, setModel] = useState(savedModel);
	const [key, setKey] = useState("");
	const [present, setPresent] = useState<boolean | null>(null);
	const [busy, setBusy] = useState(false);
	const keyMutating = useRef(false);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => { setUrl(savedUrl); setModel(savedModel); setKey(""); }, [savedUrl, savedModel]);
	useEffect(() => {
		// Switching engines during an accepted key write must not start a
		// read whose older response can later overwrite that acknowledgement.
		if (busy) return;
		let stale = false;
		setPresent(null);
		if (shown && savedUrl) void fetch("/api/stt/custom-key").then(async response => {
			if (!response.ok) throw new Error();
			const result = await response.json() as { keyPresent: boolean };
			if (!stale) setPresent(result.keyPresent);
		}).catch(() => { if (!stale) setError("Could not check transcription server key"); });
		return () => { stale = true; };
	}, [savedUrl, shown, busy]);
	const dirty = url !== savedUrl || model !== savedModel;
	const locked = active || preference.saving || busy;
	const canSaveKey = !locked && !dirty && present !== null && Boolean(key.trim());
	function fold() {
		onFold();
		if (isInteractionScopeEligible(triggerRef.current, interactions)) triggerRef.current?.focus();
	}
	function cancel() {
		setUrl(savedUrl); setModel(savedModel); setKey(""); setError(null);
		fold();
	}
	function fieldKey(event: KeyboardEvent<HTMLInputElement>, action: () => void) {
		if (event.defaultPrevented || event.nativeEvent.isComposing || !isInteractionScopeEligible(event.currentTarget, interactions)) return;
		if (event.key === "Escape") {
			interactions?.claimEscape(event);
			event.preventDefault();
			fold();
		} else if (event.key === "Enter") {
			event.preventDefault();
			action();
		}
	}
	async function saveEndpoint() {
		if (locked || !dirty) return;
		const base = normalizeBaseUrl(url);
		if (!base || !model.trim()) { setError("Enter an HTTP(S) API base URL and model name"); return; }
		setError(null);
		if (await preference.savePatch({ customBaseUrl: base, customModel: model.trim() })) { setUrl(base); setModel(model.trim()); }
	}
	async function changeKey(method: "PUT" | "DELETE") {
		if (keyMutating.current || locked || dirty || (method === "PUT" ? !canSaveKey : !present)) return;
		keyMutating.current = true;
		setBusy(true); setError(null);
		try {
			const response = await fetch("/api/stt/custom-key", { method, headers: { "content-type": "application/json" }, body: JSON.stringify({ baseUrl: savedUrl, ...(method === "PUT" ? { key } : {}) }) });
			const result = await response.json() as { keyPresent?: boolean; message?: string };
			if (!response.ok || typeof result.keyPresent !== "boolean") throw new Error(result.message ?? "Could not save transcription server key");
			setPresent(result.keyPresent); setKey("");
		} catch (error) { setError(error instanceof Error ? error.message : "Could not save transcription server key"); }
		finally { keyMutating.current = false; setBusy(false); }
	}
	// Returning no DOM while keeping this owner mounted preserves private
	// drafts without leaving hidden credential fields or interaction targets.
	if (!shown) return null;
	return <div>
		<button ref={triggerRef} type="button" data-testid="dictation-custom-editor-toggle" aria-expanded={editing} onClick={onToggle}
			className="flex w-full items-center justify-between gap-3 rounded-sm px-1 py-1.5 text-left text-xs transition-colors hover:bg-accent/50">
			<span className="font-ui text-foreground">Transcription server</span>
			<span className="max-w-[60%] truncate font-mono text-[11px] text-muted-foreground">{savedUrl || "Not configured"}</span>
		</button>
		{editing && <div data-testid="dictation-custom-editor" className="flex flex-col gap-2">
			<SettingsRow label="Base URL" hint="OpenAI-compatible API base, including /v1 if required">
				<input ref={urlRef} type="text" className={inputClass} aria-label="Transcription server base URL" value={url} maxLength={2048} disabled={locked} onChange={e => setUrl(e.target.value)} onKeyDown={e => fieldKey(e, () => void saveEndpoint())} placeholder="http://localhost:8000/v1" />
			</SettingsRow>
			<SettingsRow label="Model">
				<input type="text" className={inputClass} aria-label="Transcription server model" value={model} maxLength={256} disabled={locked} onChange={e => setModel(e.target.value)} onKeyDown={e => fieldKey(e, () => void saveEndpoint())} />
			</SettingsRow>
			{dirty && <div className="flex justify-end gap-2"><button type="button" className={actionClass} disabled={locked} onClick={() => void saveEndpoint()}>Save</button></div>}
			{savedUrl && <>
				<SettingsRow label="API key" hint="Optional; bound to this server">
					<input className={inputClass} aria-label="Transcription server key" type="password" value={key} disabled={locked || dirty || present === null} onChange={e => setKey(e.target.value)} onKeyDown={e => fieldKey(e, () => void changeKey("PUT"))} placeholder={present ? "••••••••" : "Paste key…"} autoComplete="off" />
				</SettingsRow>
				<div className="flex justify-end gap-2">
					{present && <button type="button" className={actionClass} disabled={locked || dirty} onClick={() => void changeKey("DELETE")}>Delete key</button>}
					<button type="button" className={actionClass} disabled={!canSaveKey} onClick={() => void changeKey("PUT")}>Save key</button>
				</div>
			</>}
			<div className="flex justify-end"><button type="button" className={actionClass} disabled={locked} onClick={cancel}>Cancel</button></div>
			<p className="text-[11px] text-muted-foreground/70">Audio is sent to this server. Localhost refers to the machine running LearnHarness.</p>
			{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
		</div>}
	</div>;
}
