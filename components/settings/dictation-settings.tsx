"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { DICTATION_ENGINES, GROQ_DICTATION_MODELS, isDictationEngineId, isGroqDictationModel, normalizeBaseUrl, type AppleSpeechStatus, type LocalSttStatus } from "@/src/core";
import { AppleDictationLanguageSetting } from "@/components/apple-dictation-language";
import { useDictationLanguage } from "@/components/dictation-preference";
import { useDictationActive } from "@/components/dictation-state";
import { SettingsMenuTrigger, SettingsRow } from "./controls";
import { MenuShell } from "@/components/menu-shell";
import { useInteractionLayers, useOptionalInteractionLayers } from "@/components/interaction-layers";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";

/** Small fixed catalog, using the same shell and keyboard behavior as the
 * other settings menus. No search box needed for two or five choices. */
function DictationChoiceMenu({ label, selected, choices, placeholder, testid, disabled, onPick }: {
	label: string;
	selected: string;
	choices: readonly { id: string; label: string }[];
	placeholder: string;
	testid: string;
	disabled: boolean;
	onPick: (id: string) => void;
}) {
	const [open, setOpen] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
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

/** Whether this server can run Apple Speech; null until it answers. */
function useAppleSpeechAvailable(): boolean | null {
	const [available, setAvailable] = useState<boolean | null>(null);
	useEffect(() => {
		let stale = false;
		void fetch("/api/stt/apple").then(async response => {
			const status = response.ok ? await response.json() as AppleSpeechStatus : null;
			if (!stale) setAvailable(status?.available === true);
		}).catch(() => { if (!stale) setAvailable(false); });
		return () => { stale = true; };
	}, []);
	return available;
}

export function DictationEngineSetting() {
	const preference = useDictationLanguage();
	const active = useDictationActive();
	const appleAvailable = useAppleSpeechAvailable();
	const selected = preference.selectedEngine ?? "";
	// Apple Speech is offered only where it runs. A saved choice stays
	// visible so the learner sees what is selected (its settings explain).
	const engines = DICTATION_ENGINES.filter(engine => engine.id !== "apple" || appleAvailable === true || selected === "apple");
	const placeholder = preference.section === undefined ? "Loading…" : preference.selectedEngine === undefined ? "Engine not confirmed" : "Choose an engine";
	const disabled = active || preference.saving || preference.section === undefined;
	return <>
		<SettingsRow label="Engine" dimmed={active} testid="row-dictation-engine">
			<DictationChoiceMenu label="Dictation engine" selected={selected} choices={engines} placeholder={placeholder}
				testid="dictation-engine" disabled={disabled} onPick={value => {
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

export function ParakeetDictationSettings() {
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
				const response = await fetch("/api/stt/local");
				if (!response.ok) throw new Error("Could not check speech model");
				const next = await response.json() as LocalSttStatus;
				if (!cancelled && gen === generation.current) { setStatus(next); setError(null); }
			} catch {
				if (!cancelled && gen === generation.current) setError("Could not check speech model");
			} finally { if (!cancelled) timer = setTimeout(poll, 1000); }
		};
		void poll();
		return () => { mounted.current = false; cancelled = true; clearTimeout(timer); };
	}, []);
	async function action(method: "POST" | "DELETE") {
		if (mutating.current) return;
		mutating.current = true;
		const gen = ++generation.current;
		setBusy(true); setError(null);
		try {
			const response = await fetch("/api/stt/local/model", { method });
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
	return <>
		<SettingsRow label="Parakeet TDT 0.6B v3" hint={model?.state === "downloading" ? `Downloading ${mb(model.receivedBytes)} of ${mb(model.totalBytes)}…` : model?.state === "ready" ? `Ready · ${mb(model.totalBytes)}` : model ? `Download · ${mb(model.totalBytes)}` : "Checking model…"}>
			{model && <button type="button" disabled={active || busy} className={actionClass} onClick={() => void action(model.state === "missing" ? "POST" : "DELETE")}>
				{model.state === "missing" ? "Download" : model.state === "downloading" ? "Cancel" : "Remove"}
			</button>}
		</SettingsRow>
		{model?.state === "downloading" && <progress aria-label="Speech model download" className="h-1 w-full" max={model.totalBytes} value={model.receivedBytes} />}
		<SettingsRow label="Dictation language" hint="25 European languages"><span className="text-xs text-muted-foreground">Automatic</span></SettingsRow>
		<p className="text-[11px] text-muted-foreground/70">Audio is processed on the machine running LearnHarness, without a cloud transcription service.</p>
		{(error || (model?.state === "missing" && model.error)) && <p role="alert" className="text-xs text-destructive">{error || (model?.state === "missing" && model.error)}</p>}
	</>;
}

export function AppleDictationSettings() {
	const preference = useDictationLanguage();
	const active = useDictationActive();
	const [status, setStatus] = useState<AppleSpeechStatus | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	// Serialized polls and mutations, as for Parakeet: a delayed GET cannot overwrite an action.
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
				const response = await fetch("/api/stt/apple");
				if (!response.ok) throw new Error();
				const next = await response.json() as AppleSpeechStatus;
				if (!cancelled && gen === generation.current) { setStatus(next); setError(null); }
			} catch {
				if (!cancelled && gen === generation.current) setError("Could not check Apple Speech");
			} finally { if (!cancelled) timer = setTimeout(poll, 1000); }
		};
		void poll();
		return () => { mounted.current = false; cancelled = true; clearTimeout(timer); };
	}, []);
	async function mutate(work: () => Promise<AppleSpeechStatus | null>, failure: string): Promise<boolean> {
		if (mutating.current) return false;
		mutating.current = true;
		const gen = ++generation.current;
		setBusy(true); setError(null);
		try {
			const next = await work();
			if (next && mounted.current && gen === generation.current) setStatus(next);
			return next !== null;
		} catch (error) {
			if (mounted.current) setError(error instanceof Error && error.message ? error.message : failure);
			return false;
		} finally {
			mutating.current = false;
			if (mounted.current) setBusy(false);
		}
	}
	async function model(method: "POST" | "DELETE"): Promise<AppleSpeechStatus> {
		const response = await fetch("/api/stt/apple/model", { method });
		const body = await response.json() as AppleSpeechStatus & { error?: string };
		if (!response.ok) throw new Error(body.error ?? "Could not change the speech model");
		return body;
	}
	// macOS downloads a newly picked language right away: it owns the model
	// and there is no size to agree to.
	const pickLanguage = (locale: string) => mutate(async () => {
		if (!await preference.savePatch({ appleLocale: locale })) return null;
		return model("POST");
	}, "Could not change the dictation language");
	const ready = status?.available ? status : null;
	return <>
		<SettingsRow label="Apple Speech" testid="row-apple-speech" hint={!status ? "Checking…"
			: !ready ? "Not available on this computer. Apple Speech needs macOS 26 or later."
				: ready.state === "ready" ? `Ready · ${ready.label}`
					: ready.state === "downloading" ? `Downloading ${ready.label} · ${Math.floor(ready.fraction * 100)}%`
						: `${ready.label} speech model not downloaded`}>
			{ready && ready.state !== "ready" && <button type="button" disabled={active || busy} className={actionClass}
				onClick={() => void mutate(() => model(ready.state === "missing" ? "POST" : "DELETE"), "Could not change the speech model")}>
				{ready.state === "missing" ? "Download" : "Cancel"}
			</button>}
		</SettingsRow>
		{ready?.state === "downloading" && <progress aria-label="Speech model download" className="h-1 w-full" max={1} value={ready.fraction} />}
		{ready && <AppleDictationLanguageSetting locale={ready.locale} label={ready.label} locales={ready.locales}
			disabled={active || busy || preference.saving || preference.section === undefined} dimmed={active} onPick={pickLanguage} />}
		<p className="text-[11px] text-muted-foreground/70">Audio is processed by macOS on the machine running LearnHarness, without a cloud transcription service. macOS manages the language models.</p>
		{(error || (ready?.state === "missing" && ready.error)) && <p role="alert" className="text-xs text-destructive">{error || (ready?.state === "missing" && ready.error)}</p>}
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
					<input className={inputClass} aria-label="Transcription server key" type="password" value={key} disabled={locked || dirty || present === null} onChange={e => setKey(e.target.value)} onKeyDown={e => fieldKey(e, () => void changeKey("PUT"))} placeholder={present ? "Configured" : "Not set"} autoComplete="off" />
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
