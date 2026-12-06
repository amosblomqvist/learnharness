"use client";

import { useEffect, useRef, useState } from "react";
import { DICTATION_ENGINES, GROQ_DICTATION_MODELS, isDictationEngineId, isGroqDictationModel, normalizeBaseUrl, type LocalSttStatus } from "@/src/core";
import { useDictationLanguage } from "@/components/dictation-preference";
import { useDictationActive } from "@/components/dictation-state";
import { SettingsRow, ThinSelect } from "./controls";

export function DictationEngineSetting({ deepgramReady }: { deepgramReady: boolean }) {
	const preference = useDictationLanguage();
	const active = useDictationActive();
	const selected = preference.section?.engine ?? (deepgramReady ? "deepgram" : "");
	const disabled = active || preference.saving || preference.section === undefined;
	return <>
		<SettingsRow label="Engine" dimmed={active} testid="row-dictation-engine">
			<ThinSelect value={selected} ariaLabel="Dictation engine" testid="dictation-engine" disabled={disabled} onChange={value => {
				if (isDictationEngineId(value)) void preference.savePatch({ engine: value });
			}}>
				{!selected && <option value="" disabled>Choose an engine</option>}
				{DICTATION_ENGINES.map(engine => <option key={engine.id} value={engine.id}>{engine.label}</option>)}
			</ThinSelect>
		</SettingsRow>
		{preference.error && <p role="alert" className="text-xs text-destructive">{preference.error}</p>}
	</>;
}

export function GroqDictationModelSetting() {
	const preference = useDictationLanguage();
	const active = useDictationActive();
	return <SettingsRow label="Model" dimmed={active}>
		<ThinSelect ariaLabel="Groq dictation model" value={preference.section?.groqModel ?? GROQ_DICTATION_MODELS[0]} disabled={active || preference.saving} onChange={value => {
			if (isGroqDictationModel(value)) void preference.savePatch({ groqModel: value });
		}}>
			{GROQ_DICTATION_MODELS.map(model => <option key={model} value={model}>{model}</option>)}
		</ThinSelect>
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

export function CustomDictationSettings() {
	const preference = useDictationLanguage();
	const active = useDictationActive();
	const savedUrl = preference.section?.customBaseUrl ?? "";
	const savedModel = preference.section?.customModel ?? "";
	const [url, setUrl] = useState(savedUrl);
	const [model, setModel] = useState(savedModel);
	const [key, setKey] = useState("");
	const [present, setPresent] = useState<boolean | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => { setUrl(savedUrl); setModel(savedModel); setKey(""); }, [savedUrl, savedModel]);
	useEffect(() => {
		let stale = false;
		setPresent(null);
		if (savedUrl) void fetch("/api/stt/custom-key").then(async response => {
			if (!response.ok) throw new Error();
			const result = await response.json() as { keyPresent: boolean };
			if (!stale) setPresent(result.keyPresent);
		}).catch(() => { if (!stale) setError("Could not check transcription server key"); });
		return () => { stale = true; };
	}, [savedUrl]);
	const dirty = url !== savedUrl || model !== savedModel;
	const locked = active || preference.saving || busy;
	async function saveEndpoint() {
		const base = normalizeBaseUrl(url);
		if (!base || !model.trim()) { setError("Enter an HTTP(S) API base URL and model name"); return; }
		setError(null);
		if (await preference.savePatch({ customBaseUrl: base, customModel: model.trim() })) { setUrl(base); setModel(model.trim()); }
	}
	async function changeKey(method: "PUT" | "DELETE") {
		setBusy(true); setError(null);
		try {
			const response = await fetch("/api/stt/custom-key", { method, headers: { "content-type": "application/json" }, body: JSON.stringify({ baseUrl: savedUrl, ...(method === "PUT" ? { key } : {}) }) });
			const result = await response.json() as { keyPresent?: boolean; message?: string };
			if (!response.ok || typeof result.keyPresent !== "boolean") throw new Error(result.message ?? "Could not save transcription server key");
			setPresent(result.keyPresent); setKey("");
		} catch (error) { setError(error instanceof Error ? error.message : "Could not save transcription server key"); }
		finally { setBusy(false); }
	}
	return <>
		<SettingsRow label="Base URL" hint="OpenAI-compatible API base, including /v1 if required">
			<input className={inputClass} aria-label="Transcription server base URL" value={url} maxLength={2048} disabled={locked} onChange={e => setUrl(e.target.value)} placeholder="http://localhost:8000/v1" />
		</SettingsRow>
		<SettingsRow label="Model">
			<input className={inputClass} aria-label="Transcription server model" value={model} maxLength={256} disabled={locked} onChange={e => setModel(e.target.value)} />
		</SettingsRow>
		{dirty && <div className="flex justify-end gap-2"><button type="button" className={actionClass} disabled={locked} onClick={() => { setUrl(savedUrl); setModel(savedModel); setError(null); }}>Cancel</button><button type="button" className={actionClass} disabled={locked} onClick={() => void saveEndpoint()}>Save</button></div>}
		{savedUrl && <>
			<SettingsRow label="API key" hint="Optional; bound to this server">
				<input className={inputClass} aria-label="Transcription server key" type="password" value={key} disabled={locked || dirty || present === null} onChange={e => setKey(e.target.value)} placeholder={present ? "Configured" : "Not set"} autoComplete="off" />
			</SettingsRow>
			<div className="flex justify-end gap-2">
				{present && <button type="button" className={actionClass} disabled={locked || dirty} onClick={() => void changeKey("DELETE")}>Delete key</button>}
				<button type="button" className={actionClass} disabled={locked || dirty || present === null || !key.trim()} onClick={() => void changeKey("PUT")}>Save key</button>
			</div>
		</>}
		<p className="text-[11px] text-muted-foreground/70">Audio is sent to this server. Localhost refers to the machine running LearnHarness.</p>
		{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
	</>;
}
