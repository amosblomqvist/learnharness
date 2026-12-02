"use client";

import { useEffect, useState, type FormEvent } from "react";
import { RefreshCw, Settings, Trash2, X } from "lucide-react";
import { usePlugins } from "@/components/plugins";
import type { FrontendPlugin } from "@/components/plugin-manager";
import { Button } from "@/components/ui/button";
import {
	DEFAULT_PLUGIN_SOURCES,
	MAX_PLUGIN_SOURCES,
	normalizeAndValidatePluginSourceUrl,
	normalizePluginSourceId,
	type PluginSourceRepo,
} from "@/src/core";
import { SettingsRow, SettingsSection, Toggle } from "./controls";
import {
	resetPluginSources,
	savePluginSources,
	usePluginSourcesSettings,
} from "./plugin-sources-settings";

export const PLUGIN_TRUST_WARNING = "Only enable plugins you trust. Plugins run trusted local code with broad file and network access; they are not sandboxed. A broken plugin may require restarting LearnHarness.";
export const PLUGIN_TRUST_WARNING_STORAGE_KEY = "learnharness.pluginTrustWarningDismissed";

export function PluginsSection({ onOpenSettings, origin = "community" }: { onOpenSettings?: (pluginId: string) => void; origin?: "core" | "community" }) {
	const { manager, snapshot } = usePlugins();
	const [trustWarningDismissed, setTrustWarningDismissed] = useState(false);
	useEffect(() => {
		try {
			if (window.localStorage.getItem(PLUGIN_TRUST_WARNING_STORAGE_KEY) === "1") {
				setTrustWarningDismissed(true);
			}
		} catch {
			// ignore storage errors
		}
	}, []);
	const dismissTrustWarning = () => {
		setTrustWarningDismissed(true);
		try {
			window.localStorage.setItem(PLUGIN_TRUST_WARNING_STORAGE_KEY, "1");
		} catch {
			// ignore storage errors
		}
	};
	const core = origin === "core";
	const plugins = snapshot.plugins.filter(plugin => plugin.info.origin === origin);
	return <SettingsSection title={core ? "Core plugins" : "Community plugins"} testid={core ? "section-core-plugins" : "section-plugins"}>
		{!core && <>
		{!trustWarningDismissed && (
			<div data-testid="plugin-trust-warning" className="flex items-start justify-between gap-2">
				<p className="font-prose text-sm text-muted-foreground">{PLUGIN_TRUST_WARNING}</p>
				<button
					type="button"
					onClick={dismissTrustWarning}
					aria-label="Dismiss plugin trust warning"
					data-testid="dismiss-plugin-trust-warning"
					className="mt-0.5 shrink-0 rounded-sm p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
				>
					<X className="size-3.5" aria-hidden="true" />
				</button>
			</div>
		)}
		<details data-testid="plugin-install-help" className="text-xs text-muted-foreground">
			<summary className="w-fit cursor-pointer list-none text-muted-foreground underline underline-offset-2 hover:text-foreground [&::-webkit-details-marker]:hidden">How to install a plugin</summary>
			<ol className="mt-2 list-decimal space-y-2 pl-5">
				<li>Clone or copy the plugin into the directory below, using its plugin ID as the folder name.</li>
				<li>For source projects, follow the repository’s dependency setup and run <code>npm run build</code>. Prebuilt packages already contain <code>dist/manifest.json</code> and need no build.</li>
				<li>Refresh the list, then enable the plugin. New plugins are disabled by default.</li>
				<li>Restart LearnHarness after changing loaded code. Preserve <code>data/</code> beside <code>dist/</code> when updating.</li>
			</ol>
		</details>
		<div data-testid="plugin-authoring-help" className="space-y-2 border-t border-border/60 pt-3">
			<h3 className="text-xs font-medium text-foreground">Build a plugin</h3>
			<p className="font-prose text-sm text-muted-foreground">Download the authoring skill for your coding agent.</p>
			<Button variant="outline" size="sm" asChild><a href="/plugin-authoring/learnharness-plugins.zip" download={`learnharness-plugins-${process.env.LH_VERSION ?? "authoring"}.zip`} data-testid="download-plugin-authoring">Download authoring skill</a></Button>
		</div>
		<div data-testid="plugin-directory" className="border-t border-border/60 pt-3">
			<p className="text-xs text-muted-foreground">Plugins directory</p>
			<div className="mt-1 flex items-center gap-3">
				<code className="min-w-0 flex-1 break-all text-xs select-text">{snapshot.directory}</code>
				<Button variant="outline" size="icon-sm" aria-label="Refresh plugins" title="Refresh plugins" aria-busy={snapshot.refreshing}
					disabled={!manager || snapshot.refreshing || snapshot.plugins.some(plugin => plugin.busy)} onClick={() => void manager?.refresh()}>
					<RefreshCw aria-hidden="true" className={snapshot.refreshing ? "animate-spin" : undefined} />
				</Button>
			</div>
		</div>
		{snapshot.conflicts.map(conflict => <p role="alert" key={conflict.id} className="break-words text-xs text-destructive">{conflict.error}</p>)}
		</>}
		{snapshot.error && <p role="alert" className="text-xs text-destructive">{snapshot.error}</p>}
		{snapshot.loading ? <p role="status" className="text-xs text-muted-foreground">Loading plugins…</p>
			: plugins.length === 0 ? <p className="text-xs text-muted-foreground">{core ? "No Core plugins available." : "No community plugins installed."}</p>
				: plugins.map(plugin => <PluginRow key={plugin.info.id} plugin={plugin}
					onSettings={() => onOpenSettings?.(plugin.info.id)} />)}
		{!core && <PluginRepositoriesSection />}
	</SettingsSection>;
}

function derivePluginSourceLabel(url: string, rawLabel: string): string {
	const trimmed = rawLabel.trim();
	if (trimmed) return trimmed;
	try {
		const parsed = new URL(url);
		if (parsed.hostname === "github.com") {
			const parts = parsed.pathname.split("/").filter(Boolean);
			if (parts.length >= 2) return `${parts[0]}/${parts[1]}`;
		}
		return `${parsed.hostname}${parsed.pathname.replace(/\/+$/, "")}`;
	} catch {
		return url;
	}
}

function uniquePluginSourceId(url: string, existing: readonly PluginSourceRepo[]): string {
	const base = normalizePluginSourceId(undefined, url);
	const ids = new Set(existing.map((repo) => repo.id));
	if (!ids.has(base)) return base;
	let suffix = 2;
	while (ids.has(`${base}-${suffix}`)) suffix++;
	return `${base}-${suffix}`;
}

function PluginRepositoriesSection() {
	const repos = usePluginSourcesSettings();
	const [urlInput, setUrlInput] = useState("");
	const [labelInput, setLabelInput] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const defaultUrl = DEFAULT_PLUGIN_SOURCES[0]?.url;
	const hasDefault = defaultUrl
		? repos.some((repo) => repo.url.toLowerCase() === defaultUrl.toLowerCase())
		: true;

	async function handleAdd(e: FormEvent) {
		e.preventDefault();
		setError(null);
		const validated = normalizeAndValidatePluginSourceUrl(urlInput);
		if (!validated.ok) {
			setError(validated.error);
			return;
		}
		const duplicate = repos.some((repo) => {
			const normalized = normalizeAndValidatePluginSourceUrl(repo.url);
			const existingUrl = normalized.ok ? normalized.url : repo.url;
			return existingUrl.toLowerCase() === validated.url.toLowerCase();
		});
		if (duplicate) {
			setError("Repository is already configured.");
			return;
		}
		if (repos.length >= MAX_PLUGIN_SOURCES) {
			setError(`Maximum of ${MAX_PLUGIN_SOURCES} repositories allowed.`);
			return;
		}
		const nextRepo: PluginSourceRepo = {
			id: uniquePluginSourceId(validated.url, repos),
			url: validated.url,
			label: derivePluginSourceLabel(validated.url, labelInput),
			enabled: true,
		};
		setBusy(true);
		try {
			await savePluginSources([...repos, nextRepo]);
			setUrlInput("");
			setLabelInput("");
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to save repository.");
		} finally {
			setBusy(false);
		}
	}

	async function handleToggle(id: string, enabled: boolean) {
		setError(null);
		setBusy(true);
		try {
			await savePluginSources(repos.map((repo) => (repo.id === id ? { ...repo, enabled } : repo)));
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to update repository.");
		} finally {
			setBusy(false);
		}
	}

	async function handleRemove(id: string) {
		setError(null);
		setBusy(true);
		try {
			await savePluginSources(repos.filter((repo) => repo.id !== id));
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to remove repository.");
		} finally {
			setBusy(false);
		}
	}

	async function handleRestoreDefault() {
		setError(null);
		setBusy(true);
		try {
			if (repos.length === 0) {
				await resetPluginSources();
			} else if (DEFAULT_PLUGIN_SOURCES[0]) {
				await savePluginSources([DEFAULT_PLUGIN_SOURCES[0], ...repos]);
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to restore default repository.");
		} finally {
			setBusy(false);
		}
	}

	return (
		<div data-testid="plugin-repositories" className="space-y-3 border-t border-border/60 pt-3">
			<div className="flex items-center justify-between gap-2">
				<h3 className="text-xs font-medium text-foreground">Plugin repositories</h3>
				{!hasDefault && (
					<Button
						type="button"
						variant="outline"
						size="sm"
						data-testid="restore-default-plugin-repos"
						disabled={busy}
						onClick={() => void handleRestoreDefault()}
					>
						Restore default repository
					</Button>
				)}
			</div>
			{repos.length === 0 ? (
				<p className="text-xs text-muted-foreground">No plugin repositories configured.</p>
			) : (
				<div className="space-y-2">
					{repos.map((repo) => {
						const displayLabel = repo.label ?? repo.url;
						return (
							<div
								key={repo.id}
								data-testid={`plugin-repo-${repo.id}`}
								className="flex items-center justify-between gap-3 rounded-sm border border-border/60 px-2.5 py-2"
							>
								<div className="min-w-0 flex-1">
									<p className="truncate text-xs font-medium text-foreground">{displayLabel}</p>
									<p className="truncate text-[11px] text-muted-foreground select-all">{repo.url}</p>
								</div>
								<div className="flex shrink-0 items-center gap-2">
									<Toggle
										label={`Enable ${displayLabel}`}
										checked={repo.enabled ?? true}
										disabled={busy}
										onChange={(enabled) => void handleToggle(repo.id, enabled)}
									/>
									<Button
										type="button"
										variant="ghost"
										size="icon-sm"
										aria-label={`Remove repository ${displayLabel}`}
										title={`Remove repository ${displayLabel}`}
										disabled={busy}
										onClick={() => void handleRemove(repo.id)}
									>
										<Trash2 className="size-3.5" aria-hidden="true" />
									</Button>
								</div>
							</div>
						);
					})}
				</div>
			)}
			<form onSubmit={(e) => void handleAdd(e)} className="flex flex-wrap items-center gap-2">
				<input
					type="text"
					value={urlInput}
					onChange={(e) => {
						setUrlInput(e.target.value);
						if (error) setError(null);
					}}
					placeholder="owner/repo or https://.../registry.json"
					aria-label="Plugin repository URL"
					data-testid="add-plugin-repo-input"
					disabled={busy}
					className="h-7 min-w-[14rem] flex-1 rounded-sm border border-border bg-background px-2 font-ui text-xs text-foreground outline-none placeholder:text-muted-foreground/60"
				/>
				<input
					type="text"
					value={labelInput}
					onChange={(e) => setLabelInput(e.target.value)}
					placeholder="Label (optional)"
					aria-label="Plugin repository label"
					data-testid="add-plugin-repo-label-input"
					disabled={busy}
					className="h-7 w-36 rounded-sm border border-border bg-background px-2 font-ui text-xs text-foreground outline-none placeholder:text-muted-foreground/60"
				/>
				<Button type="submit" variant="outline" size="sm" disabled={busy} data-testid="add-plugin-repo-button">
					Add
				</Button>
			</form>
			{error && (
				<p role="alert" className="text-xs text-destructive">
					{error}
				</p>
			)}
		</div>
	);
}

function PluginRow({ plugin, onSettings }: { plugin: FrontendPlugin; onSettings: () => void }) {
	const { manager, snapshot } = usePlugins();
	const { info } = plugin;
	const name = info.manifest?.name ?? info.id;
	return <div className="border-t border-border/60 pt-3" data-testid={`plugin-${info.id}`}>
		<SettingsRow label={name} hint={[info.origin === "community" ? info.manifest?.version : undefined, plugin.busy ? "Saving…" : plugin.error ? "Error" : plugin.phase === "loading" ? "Loading…" : info.enabled ? "Enabled" : "Disabled"].filter(Boolean).join(" · ")}>
			<div className="flex shrink-0 items-center gap-2">
				{info.enabled && <button type="button" aria-label={`Settings for ${name}`} title={`Settings for ${name}`}
					className="flex size-7 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					onClick={onSettings}><Settings className="size-3.5" aria-hidden="true" /></button>}
				<Toggle label={`Enable ${name}`} checked={info.enabled} disabled={!manager || plugin.busy || snapshot.refreshing || (!info.manifest && !info.enabled)} onChange={enabled => void manager?.setEnabled(info.id, enabled)} />
			</div>
		</SettingsRow>
		{info.manifest?.description && <p className="mt-1 font-prose text-sm text-muted-foreground">{info.manifest.description}</p>}
		{plugin.error && <p role="alert" className="mt-2 break-words text-xs text-destructive">{plugin.error}</p>}
	</div>;
}
