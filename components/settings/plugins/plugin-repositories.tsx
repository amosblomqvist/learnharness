"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
	DEFAULT_PLUGIN_SOURCES,
	MAX_PLUGIN_SOURCES,
	normalizeAndValidatePluginSourceUrl,
	normalizePluginSourceId,
	type PluginSourceRepo,
} from "@/src/core";
import { SettingsGroup, Toggle } from "../controls";
import {
	resetPluginSources,
	savePluginSources,
	usePluginSourcesSettings,
} from "../plugin-sources-settings";

function derivePluginSourceLabel(url: string): string {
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

export function PluginRepositoriesSection() {
	const repos = usePluginSourcesSettings();
	const [urlInput, setUrlInput] = useState("");
	const [adding, setAdding] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const openButton = useRef<HTMLButtonElement>(null);
	const refocus = useRef(false);
	const closeForm = () => { refocus.current = true; setAdding(false); };
	useEffect(() => {
		if (adding || !refocus.current) return;
		refocus.current = false;
		openButton.current?.focus();
	}, [adding]);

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
			label: derivePluginSourceLabel(validated.url),
			enabled: true,
		};
		setBusy(true);
		try {
			await savePluginSources([...repos, nextRepo]);
			setUrlInput("");
			closeForm();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to save repository.");
		} finally {
			setBusy(false);
		}
	}

	function cancelAdd() {
		closeForm();
		setUrlInput("");
		setError(null);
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
		<SettingsGroup label="Plugin repositories" testid="plugin-repositories">
			{repos.length === 0 && <p className="text-xs text-muted-foreground">No plugin repositories configured.</p>}
			{repos.map((repo) => {
				const displayLabel = repo.label ?? repo.url;
				return (
					<div key={repo.id} data-testid={`plugin-repo-${repo.id}`} className="flex items-center justify-between gap-3 py-1">
						<div className="min-w-0 flex-1">
							<p className="truncate font-prose text-(length:--lh-prose-size)">{displayLabel}</p>
							<p className="truncate text-xs text-muted-foreground/70 select-all">{repo.url}</p>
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
			{!hasDefault && (
				<div>
					<Button type="button" variant="outline" size="sm" data-testid="restore-default-plugin-repos" disabled={busy} onClick={() => void handleRestoreDefault()}>
						Restore default repository
					</Button>
				</div>
			)}
			{adding ? (
				<form
					onSubmit={(e) => void handleAdd(e)}
					onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); cancelAdd(); } }}
					className="flex flex-wrap items-center gap-2"
				>
					<input
						type="text"
						autoFocus
						value={urlInput}
						onChange={(e) => {
							setUrlInput(e.target.value);
							if (error) setError(null);
						}}
						placeholder="owner/repo or https://.../registry.json"
						aria-label="Plugin repository URL"
						data-testid="add-plugin-repo-input"
						disabled={busy}
						className="h-8 min-w-[14rem] flex-1 rounded-md border border-border bg-background px-2 font-ui text-xs text-foreground outline-none placeholder:text-muted-foreground/60"
					/>
					<Button type="submit" variant="outline" size="sm" disabled={busy} data-testid="add-plugin-repo-button">Add</Button>
					<Button type="button" variant="ghost" size="sm" disabled={busy} data-testid="add-plugin-repo-cancel" onClick={cancelAdd}>Cancel</Button>
				</form>
			) : (
				<div>
					<Button ref={openButton} type="button" variant="ghost" size="sm" data-testid="add-plugin-repo-open" disabled={busy} onClick={() => setAdding(true)}>+ Add repository</Button>
				</div>
			)}
			{error && (
				<p role="alert" className="text-xs text-destructive">
					{error}
				</p>
			)}
		</SettingsGroup>
	);
}
