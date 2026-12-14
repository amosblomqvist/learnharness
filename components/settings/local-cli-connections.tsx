"use client";
import { useEffect, useState } from "react";
import { LOCAL_CLI_PROVIDERS, type LocalCliId, type LocalCliOptions } from "@/src/core";
import { notifySettingsSaved } from "@/components/settings-signal";
import { Button } from "@/components/ui/button";
import { ThinSelect } from "./controls";

type Status = { enabled: boolean; options: LocalCliOptions; binary: string | null; status: string; error?: string };
const headers = { "Content-Type": "application/json", "x-learnharness-local-cli": "1" };
const inputClass = "h-8 w-full rounded-sm border border-border bg-background px-2 text-xs";

export function LocalCliConnections({ selected }: { selected: LocalCliId | null }) {
	return <div className="space-y-4" id="local-cli-connections">
		{LOCAL_CLI_PROVIDERS.map(provider => <LocalCliConnection key={provider.id} provider={provider} selected={selected === provider.id} />)}
	</div>;
}

export function LocalCliConnection({ provider, selected }: { provider: typeof LOCAL_CLI_PROVIDERS[number]; selected: boolean }) {
	const [status, setStatus] = useState<Status | null>(null);
	const [options, setOptions] = useState<LocalCliOptions>({});
	const [modelIds, setModelIds] = useState("");
	const [directories, setDirectories] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [advanced, setAdvanced] = useState(false);
	const endpoint = `/api/local-cli/${provider.id}`;
	useEffect(() => {
		const abort = new AbortController();
		fetch(endpoint, { headers, signal: abort.signal }).then(async response => {
			if (!response.ok) throw new Error("Could not load CLI settings");
			const result = await response.json() as Status;
			setStatus(result); setOptions(result.options ?? {}); setModelIds((result.options?.modelIds ?? []).join(", ")); setDirectories((result.options?.additionalDirectories ?? []).join("\n")); setError(result.error ?? null);
		}).catch(cause => { if (!abort.signal.aborted) setError(cause.message); });
		return () => abort.abort();
	}, [endpoint]);
	useEffect(() => { if (selected) setAdvanced(true); }, [selected]);
	async function save(enabled: boolean) {
		if (busy) return;
		setBusy(true); setError(null);
		try {
			const response = await fetch(endpoint, { method: "PUT", headers, body: JSON.stringify({ enabled, options: { ...options, modelIds: modelIds.split(",").map(s => s.trim()).filter(Boolean), additionalDirectories: directories.split("\n").map(s => s.trim()).filter(Boolean) } }) });
			const result = await response.json();
			if (!response.ok) throw new Error(result.error ?? "Could not save CLI settings");
			setStatus(result); setOptions(result.options ?? {}); setModelIds((result.options?.modelIds ?? []).join(", ")); setDirectories((result.options?.additionalDirectories ?? []).join("\n")); setError(result.error ?? null);
			notifySettingsSaved(provider.section);
			notifySettingsSaved("localCli");
		} catch (cause) { setError(cause instanceof Error ? cause.message : "CLI connection failed"); }
		finally { setBusy(false); }
	}
	const change = (patch: Partial<LocalCliOptions>) => setOptions(previous => ({ ...previous, ...patch }));
	return <div className="space-y-2" data-testid={`local-cli-${provider.id}`}>
		<div className="flex flex-wrap items-center gap-3">
			<span className="text-xs">{provider.label} <span className="text-muted-foreground">({provider.command})</span></span>
			<Button type="button" size="xs" variant="outline" disabled={busy || !status} onClick={() => void save(!status?.enabled)}>{busy ? "Checking…" : status?.enabled ? "Disconnect" : "Connect"}</Button>
			<button type="button" className="text-xs underline" aria-expanded={advanced} onClick={() => setAdvanced(value => !value)}>Advanced</button>
			{status?.enabled && <button type="button" className="text-xs underline" disabled={busy} onClick={() => void save(true)}>Check again</button>}
		</div>
		<p role="status" className="text-xs text-muted-foreground">{status?.status ?? "Loading…"}{status?.binary ? ` · ${status.binary}` : ""}</p>
		{advanced && <div className="space-y-3 rounded border border-border p-3">
			<p className="text-xs text-muted-foreground">Uses the CLI’s existing sign-in on the machine running LearnHarness. Select the model and effort in Models or the conversation’s model picker.</p>
			<label className="block space-y-1 text-xs">Executable path<input className={inputClass} aria-label={`${provider.label} executable path`} value={options.executable ?? ""} placeholder={`Auto-detect ${provider.command}`} onChange={e => change({ executable: e.target.value || undefined })} /></label>
			{provider.id !== "antigravity" && <label className="block space-y-1 text-xs">Additional model IDs<input className={inputClass} aria-label={`${provider.label} model IDs`} value={modelIds} placeholder="Exact model IDs, separated by commas" onChange={e => setModelIds(e.target.value)} /></label>}
			{provider.id === "antigravity" && <p className="text-xs text-muted-foreground">Models and effort levels are discovered from Antigravity. Unadvertised model IDs are unsupported.</p>}
			<label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={options.nativeTools === true} onChange={e => change({ nativeTools: e.target.checked })} />Enable native CLI tools in addition to LearnHarness tools</label>
			{options.nativeTools ? <>
				<p className="text-xs text-muted-foreground">Native tools use the CLI’s permissions and may access files outside LearnHarness’s tool controls. Approval requests requiring a terminal are rejected.</p>
				<label className="block space-y-1 text-xs">Working directory<input className={inputClass} aria-label={`${provider.label} working directory`} value={options.cwd ?? ""} placeholder="Temporary directory by default" onChange={e => change({ cwd: e.target.value || undefined })} /></label>
				<label className="block space-y-1 text-xs">Additional allowed directories<textarea className={`${inputClass} h-20`} aria-label={`${provider.label} additional directories`} value={directories} onChange={e => setDirectories(e.target.value)} /></label>
				{provider.id === "claude-code" ? <ThinSelect ariaLabel="Claude Code permission mode" value={options.permissionMode ?? "default"} onChange={value => change({ permissionMode: value })} options={[{ value: "default", label: "Default (reject unanswered approvals)" }, { value: "plan", label: "Plan" }, { value: "acceptEdits", label: "Accept edits" }, { value: "bypassPermissions", label: "Bypass permissions" }]} /> : <ThinSelect ariaLabel={`${provider.label} sandbox`} value={options.sandbox ?? (provider.id === "antigravity" ? "workspace-write" : "read-only")} onChange={value => change({ sandbox: value })} options={provider.id === "codex-cli" ? [{ value: "read-only", label: "Read only" }, { value: "workspace-write", label: "Workspace write" }, { value: "danger-full-access", label: "Full access" }] : [{ value: "workspace-write", label: "CLI sandbox" }, { value: "danger-full-access", label: "No CLI sandbox" }]} />}
			{provider.id === "antigravity" && <ThinSelect ariaLabel="Antigravity permission mode" value={options.permissionMode ?? "default"} onChange={value => change({ permissionMode: value })} options={[{ value: "default", label: "Default (reject unanswered approvals)" }, { value: "plan", label: "Plan" }, { value: "acceptEdits", label: "Accept edits" }]} />}
			</> : <p className="text-xs text-muted-foreground">LearnHarness tools and permissions are the default. Native access options take effect only when enabled above. {provider.id === "codex-cli" && "Codex also retains internal planning tools; native execution uses a read-only sandbox and approvals are rejected."}</p>}
			<Button type="button" size="xs" variant="outline" disabled={busy || !status} onClick={() => void save(status?.enabled ?? false)}>Save settings</Button>
		</div>}
		{error && <p role="alert" className="text-xs text-error">{error}</p>}
	</div>;
}
