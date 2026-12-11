"use client";

import { useState, type FormEvent } from "react";
import { ChevronRight, ExternalLink, FolderOpen, RefreshCw, Shield, Trash2 } from "lucide-react";
import { usePlugins } from "@/components/plugins";
import type { FrontendPlugin } from "@/components/plugin-manager";
import { Button } from "@/components/ui/button";
import {
	communitySource,
	DEFAULT_PLUGIN_SOURCES,
	isActivitiesEligible,
	MAX_PLUGIN_SOURCES,
	normalizeAndValidatePluginSourceUrl,
	normalizePluginSourceId,
	type PluginEntryPoint,
	type PluginSourceRepo,
} from "@/src/core";
import { SettingsRow, SettingsSection, Toggle } from "./controls";
import { useGeneralSettings } from "./general-settings";
import { PluginEnableControls } from "./plugin-enable-controls";
import { CatalogOperationStatus, CommunityPluginBrowser } from "./community-plugin-browser";
import {
	resetPluginSources,
	savePluginSources,
	usePluginSourcesSettings,
} from "./plugin-sources-settings";

export const PLUGIN_TRUST_WARNING = "Community plugins run unreviewed third-party code. They are not sandboxed and can read or change local files, including your chats and credentials, and make network requests.";

export function PluginsSection({ onOpenSettings, onEntryPointChange, origin = "community" }: { onOpenSettings?: (pluginId: string) => void; onEntryPointChange?: (pluginId: string, entryPoint: PluginEntryPoint) => void; origin?: "core" | "community" }) {
	const { manager, snapshot } = usePlugins();
	const core = origin === "core";
	const allowed = snapshot.communityEnabled === true;
	const modeBusy = snapshot.loading || snapshot.communityChanging || (!allowed && (snapshot.refreshing || snapshot.plugins.some(plugin => plugin.busy)));
	const plugins = snapshot.plugins.filter(plugin => plugin.info.origin === origin);
	const installed = snapshot.loading ? <p role="status" className="text-xs text-muted-foreground">Loading plugins…</p>
		: plugins.length === 0 ? <p className="text-xs text-muted-foreground">{core ? "No Core plugins available." : "No community plugins installed."}</p>
			: plugins.map(plugin => <PluginRow key={plugin.info.id} plugin={plugin} onSettings={() => onOpenSettings?.(plugin.info.id)} onEntryPointChange={onEntryPointChange} />);
	return <SettingsSection title={core ? "Core plugins" : "Community plugins"} testid={core ? "section-core-plugins" : "section-plugins"}>
		{snapshot.error && snapshot.error !== snapshot.communityModeError && <p role="alert" className="text-xs text-destructive">{snapshot.error}</p>}
		{core ? installed : <div className="flex flex-col gap-3 [&>*:not(:last-child)]:border-b [&>*:not(:last-child)]:border-border/60 [&>*:not(:last-child)]:pb-4">
			<div>
				<div className={allowed ? undefined : "rounded-lg border border-border bg-muted/25 p-4"}>
					<PluginSettingsAction
						label={<span className="flex items-center gap-2">{!allowed && <Shield aria-hidden="true" className="size-4 text-muted-foreground" />}Restricted mode</span>}
						hint={allowed ? "Turn off community plugins without changing your saved choices." : "Community plugins are off."}>
						<Button variant={allowed ? "outline" : "default"} type="button" disabled={!manager || modeBusy} onClick={() => void manager?.setCommunityEnabled(!allowed)}>
							{allowed ? "Turn on restricted mode" : "Exit restricted mode"}
						</Button>
					</PluginSettingsAction>
					{!allowed && <div className="mt-3 space-y-1 border-t border-border/60 pt-3 font-prose text-sm leading-relaxed text-muted-foreground">
						<p>{PLUGIN_TRUST_WARNING}</p>
						<p>Exiting restricted mode resumes any plugins you previously enabled.</p>
					</div>}
				</div>
				{snapshot.communityModeError && <div role="alert" className="mt-2 space-y-2 text-xs text-destructive"><p>{snapshot.communityModeError}</p><Button variant="outline" size="sm" disabled={!manager || snapshot.communityChanging} onClick={() => void manager?.setCommunityEnabled(false)}>Retry saving Restricted mode</Button></div>}
				{(!allowed || snapshot.communityChanging) && snapshot.catalogOperation?.phase !== "success" && <CatalogOperationStatus operation={snapshot.catalogOperation} />}
			</div>
			{allowed && !snapshot.communityChanging && <BrowseControl onOpenSettings={onOpenSettings} />}
			<div className="space-y-3" data-testid="plugin-authoring-help">
				<h3 className="text-xs uppercase tracking-widest text-muted-foreground">Build a plugin</h3>
				<PluginSettingsAction label="Authoring skill" hint="Download the authoring skill for your coding agent.">
					<Button variant="outline" size="sm" asChild><a href="/plugin-authoring/learnharness-plugins.zip" download={`learnharness-plugins-${process.env.LH_VERSION ?? "authoring"}.zip`} data-testid="download-plugin-authoring">Download authoring skill</a></Button>
				</PluginSettingsAction>
				{allowed && <details data-testid="plugin-install-help" className="group font-prose text-sm text-muted-foreground">
					<summary className="flex w-fit cursor-pointer list-none items-center gap-1 hover:text-foreground [&::-webkit-details-marker]:hidden"><ChevronRight aria-hidden="true" className="size-3 transition-transform group-open:rotate-90" /> Manual installation</summary>
					<ol className="mt-2 list-decimal space-y-2 pl-5">
						<li>Use the folder button next to Installed plugins on desktop, or find <code>plugins/</code> inside your LearnHarness data folder.</li>
						<li>Copy or clone the plugin into a folder named for its plugin ID. A prebuilt plugin contains <code>dist/manifest.json</code>; follow the project’s build instructions if it doesn’t.</li>
						<li>Refresh Installed plugins, then enable the plugin if you trust it.</li>
						<li>Restart LearnHarness after changing loaded code. Preserve the plugin’s <code>data/</code> when updating.</li>
					</ol>
				</details>}
			</div>
			{allowed && !snapshot.communityChanging && <InstalledCommunityPlugins>{installed}</InstalledCommunityPlugins>}
			<PluginRepositoriesSection />
		</div>}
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
		<div data-testid="plugin-repositories" className="space-y-3">
			<div className="flex items-center justify-between gap-2">
				<h3 className="text-xs uppercase tracking-widest text-muted-foreground">Plugin repositories</h3>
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

function PluginSettingsAction({ label, hint, children }: { label: React.ReactNode; hint: string; children: React.ReactNode }) {
	return <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
		<div className="min-w-0 font-prose">
			<div className="text-base font-semibold">{label}</div>
			<p className="text-sm text-muted-foreground">{hint}</p>
		</div>
		{children}
	</div>;
}

function InstalledCommunityPlugins({ children }: { children: React.ReactNode }) {
	const { manager, snapshot } = usePlugins();
	const openFolder = window.lh?.openPluginsFolder;
	const [folderError, setFolderError] = useState(false);
	return <div className="space-y-3" data-testid="group-installed-plugins">
		<div className="flex items-center justify-between gap-2">
			<h3 className="text-xs uppercase tracking-widest text-muted-foreground">Installed plugins</h3>
			<div className="flex items-center gap-1">
				<Button variant="ghost" size="icon-sm" aria-label="Refresh plugins" title="Refresh plugins" aria-busy={snapshot.refreshing}
					disabled={!manager || snapshot.refreshing || snapshot.plugins.some(plugin => plugin.busy)} onClick={() => void manager?.refresh()}>
					<RefreshCw aria-hidden="true" className={snapshot.refreshing ? "animate-spin" : undefined} />
				</Button>
				{openFolder && <Button variant="ghost" size="icon-sm" aria-label="Open plugins folder" title="Open plugins folder" onClick={() => {
					setFolderError(false);
					void openFolder().catch(() => setFolderError(true));
				}}><FolderOpen aria-hidden="true" /></Button>}
			</div>
		</div>
		{folderError && <p role="alert" className="font-prose text-sm text-destructive">Could not open the plugins folder.</p>}
		{snapshot.conflicts.map(conflict => <p role="alert" key={conflict.id} className="break-words font-prose text-sm text-destructive">{conflict.error}</p>)}
		{children}
	</div>;
}

// Off removes this subtree, including the open intent, even when the change
// originated in another window. Operation status lives in the window manager.
function BrowseControl({ onOpenSettings }: { onOpenSettings?: (pluginId: string) => void }) {
	const { manager, snapshot } = usePlugins();
	const [open, setOpen] = useState(false);
	return <div className="space-y-3">
		<PluginSettingsAction label="Community catalog" hint="Find and install plugins made by the community.">
			<Button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>Browse</Button>
		</PluginSettingsAction>
		{open ? <CommunityPluginBrowser onClose={() => setOpen(false)} operation={snapshot.catalogOperation} onInstall={offer => void manager?.installFromCatalog(offer)} onInstallFromRepository={plugin => void manager?.installFromStore(plugin)} onUninstall={plugin => void manager?.uninstallFromCatalog(plugin.info)} onOpenSettings={id => { setOpen(false); onOpenSettings?.(id); }} />
			: <CatalogOperationStatus operation={snapshot.catalogOperation} />}
	</div>;
}

const ENTRY_POINT_OPTIONS: readonly { value: PluginEntryPoint; label: string }[] = [
	{ value: "sidebar", label: "Sidebar" },
	{ value: "activities", label: "Activities" },
];

function PluginEntryPointSetting({ plugin, onEntryPointChange }: { plugin: FrontendPlugin; onEntryPointChange?: (pluginId: string, entryPoint: PluginEntryPoint) => void }) {
	const general = useGeneralSettings();
	const id = plugin.info.id;
	const name = plugin.info.manifest?.name ?? id;
	const value: PluginEntryPoint = general.sidebarPlugins.includes(id) ? "sidebar" : "activities";
	const off = !general.activities;
	const disabled = off || !onEntryPointChange || !general.loaded;
	const noteId = `plugin-entry-point-note-${id}`;
	function choose(next: PluginEntryPoint) {
		if (!onEntryPointChange || next === value) return;
		onEntryPointChange(id, next);
	}
	return <SettingsRow label="Entry point" hint="Where the plugin's entry point appears">
		<div className="flex flex-col items-end gap-1">
			<div role="radiogroup" aria-label={`Entry point for ${name}`} aria-describedby={off ? noteId : undefined} data-testid={`plugin-entry-point-${id}`}
				className="flex gap-1 rounded-lg border border-border/60 bg-muted/30 p-0.5">
				{ENTRY_POINT_OPTIONS.map(option => <button key={option.value} type="button" role="radio" aria-checked={option.value === value}
					data-option-value={option.value} disabled={disabled} onClick={() => choose(option.value)}
					className={`lh-pill border text-xs font-medium transition-colors disabled:opacity-60 ${option.value === value ? "border-border/60 bg-background text-foreground shadow-sm" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
					{option.label}
				</button>)}
			</div>
			{off && <p id={noteId} className="text-xs text-muted-foreground">Turn on Activities in General to use this</p>}
		</div>
	</SettingsRow>;
}

function PluginRow({ plugin, onSettings, onEntryPointChange }: { plugin: FrontendPlugin; onSettings: () => void; onEntryPointChange?: (pluginId: string, entryPoint: PluginEntryPoint) => void }) {
	const { info } = plugin;
	const { manager, snapshot } = usePlugins();
	const name = info.manifest?.name ?? info.id;
	const community = info.origin === "community";
	const status = plugin.busy ? "Saving…" : plugin.phase === "loading" ? "Loading…" : undefined;
	const controls = <div className="flex shrink-0 items-center gap-2">
		{community && info.repository && <Button asChild variant="ghost" size="icon-sm">
			<a href={communitySource(info.repository)} target="_blank" rel="noreferrer" aria-label={`Catalog source for ${name}: ${info.repository}`} title={info.repository}><ExternalLink aria-hidden="true" /></a>
		</Button>}
		{community && (info.repository || info.storeSource) && <Button variant="outline" size="sm" aria-label={`Uninstall ${name}`} title={info.enabled ? "Disable the plugin before uninstalling" : "Uninstall the build and keep its saved data"} disabled={!manager || !snapshot.catalogUninstallableIds?.includes(info.id) || snapshot.catalogOperation?.phase === "pending" || plugin.busy} onClick={() => void manager?.uninstallFromCatalog(info)}>Uninstall</Button>}
		<PluginEnableControls plugin={plugin} onSettings={onSettings} />
	</div>;
	const description = info.manifest?.description;
	return <div className="border-t border-border/60 pt-3" data-testid={`plugin-${info.id}`}>
		{community ? <div className="flex items-start justify-between gap-4">
			<div className="min-w-0 font-prose">
				<div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 break-words" data-testid="community-plugin-metadata">
					<span className="text-base font-semibold">{name}</span>
					{info.manifest && <span className="text-sm text-muted-foreground">v{info.manifest.version}</span>}
					{info.manifest?.author && <span className="text-sm text-muted-foreground">{info.manifest.author}</span>}
				</div>
				{description && <p className="mt-0.5 break-words text-sm text-muted-foreground">{description}</p>}
				{status && <p role="status" className="text-sm text-muted-foreground">{status}</p>}
			</div>
			{controls}
		</div> : <>
			<SettingsRow label={name} hint={plugin.busy ? "Saving…" : plugin.error ? "Error" : status ?? (info.enabled ? "Enabled" : "Disabled")}>{controls}</SettingsRow>
			{description && <p className="mt-1 font-prose text-sm text-muted-foreground">{description}</p>}
		</>}
		{isActivitiesEligible(plugin) && <div className="mt-3" data-testid={`plugin-entry-point-setting-${info.id}`}><PluginEntryPointSetting plugin={plugin} onEntryPointChange={onEntryPointChange} /></div>}
		{plugin.error && <p role="alert" className="mt-2 break-words text-xs text-destructive">{plugin.error}</p>}
	</div>;
}
