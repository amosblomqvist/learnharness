"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { useOptionalServerEvent } from "@/components/server-events";
import type {
	SyncProviderDescriptor,
	SyncProviderId,
	SyncResolutionChoice,
	SyncSettings,
	SyncStatusSnapshot,
} from "@/src/core";
import { SettingsGroup, SettingsRow, ThinSelect, Toggle } from "./controls.tsx";

export interface SyncCredentialMetadata {
	clientId: string | null;
	hasClientSecret: boolean;
	shadowedByEnv: boolean;
}

export interface SyncStateResponse {
	status: SyncStatusSnapshot;
	providers: SyncProviderDescriptor[];
	credentials: SyncCredentialMetadata;
}

interface AwaitingOAuthState {
	authorizeUrl: string;
	attemptId: string;
}

const DEFAULT_PROVIDERS: SyncProviderDescriptor[] = [
	{ id: "google-drive", label: "Google Drive" },
];

function formatSyncTimestamp(iso?: string): string {
	if (!iso) return "Never";
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return iso;
	return d.toLocaleString();
}

export function SyncSection({
	sync,
	resolved,
	onSectionChange,
}: {
	sync?: SyncSettings;
	resolved?: Required<SyncSettings>;
	onSectionChange?: (next: SyncSettings) => void | Promise<boolean>;
}) {
	const [data, setData] = useState<SyncStateResponse | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	const [clientIdDraft, setClientIdDraft] = useState("");
	const [clientSecretDraft, setClientSecretDraft] = useState("");
	const [awaitingOAuth, setAwaitingOAuth] = useState<AwaitingOAuthState | null>(null);

	const loadSync = useCallback(async () => {
		try {
			const res = await fetch("/api/sync");
			const body = (await res.json().catch(() => null)) as
				| (SyncStateResponse & { error?: string })
				| null;
			if (!res.ok || !body?.status) {
				setError(body?.error ?? `Failed to load sync status (${res.status})`);
				return;
			}
			setData(body);
			setError(null);
			if (body.status.auth.connected) {
				setAwaitingOAuth(null);
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void loadSync();
	}, [loadSync]);

	useOptionalServerEvent("sync-changed", () => {
		void loadSync();
	});

	const status = data?.status;
	const providers = data?.providers?.length ? data.providers : DEFAULT_PROVIDERS;
	const credentials = data?.credentials;

	const effectiveProvider: SyncProviderId =
		sync?.provider ?? resolved?.provider ?? status?.provider ?? "google-drive";
	const effectiveEnabled = sync?.enabled ?? resolved?.enabled ?? status?.enabled ?? false;
	const effectiveAutoSync = sync?.autoSync ?? resolved?.autoSync ?? status?.autoSync ?? true;

	const writeSyncSettings = async (next: SyncSettings) => {
		setError(null);
		if (onSectionChange) {
			await onSectionChange(next);
			await loadSync();
			return;
		}
		setBusy(true);
		try {
			const res = await fetch("/api/settings/sync", {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(next),
			});
			const body = (await res.json().catch(() => null)) as { error?: string } | null;
			if (!res.ok) {
				setError(body?.error ?? `Failed to update sync settings (${res.status})`);
				return;
			}
			await loadSync();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const saveCredentials = async () => {
		const trimmedId = clientIdDraft.trim();
		const trimmedSecret = clientSecretDraft.trim();
		if (!trimmedId) {
			setError("Client ID is required");
			return;
		}
		setBusy(true);
		setError(null);
		try {
			const res = await fetch("/api/sync/credentials", {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					provider: effectiveProvider,
					clientId: trimmedId,
					...(trimmedSecret ? { clientSecret: trimmedSecret } : {}),
				}),
			});
			const body = (await res.json().catch(() => null)) as {
				error?: string;
				status?: SyncStatusSnapshot;
				credentials?: SyncCredentialMetadata;
			} | null;
			if (!res.ok) {
				setError(body?.error ?? `Failed to save credentials (${res.status})`);
				return;
			}
			setClientIdDraft("");
			setClientSecretDraft("");
			if (body?.status && body?.credentials) {
				setData((prev) => ({
					status: body.status!,
					providers: prev?.providers ?? DEFAULT_PROVIDERS,
					credentials: body.credentials!,
				}));
			} else {
				await loadSync();
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const clearCredentials = async () => {
		setBusy(true);
		setError(null);
		try {
			const res = await fetch(
				`/api/sync/credentials?provider=${encodeURIComponent(effectiveProvider)}`,
				{ method: "DELETE" },
			);
			const body = (await res.json().catch(() => null)) as {
				error?: string;
				status?: SyncStatusSnapshot;
				credentials?: SyncCredentialMetadata;
			} | null;
			if (!res.ok) {
				setError(body?.error ?? `Failed to clear credentials (${res.status})`);
				return;
			}
			setClientIdDraft("");
			setClientSecretDraft("");
			setAwaitingOAuth(null);
			if (body?.status && body?.credentials) {
				setData((prev) => ({
					status: body.status!,
					providers: prev?.providers ?? DEFAULT_PROVIDERS,
					credentials: body.credentials!,
				}));
			} else {
				await loadSync();
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const startOAuth = async () => {
		setBusy(true);
		setError(null);
		try {
			const res = await fetch("/api/sync/oauth/start", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ provider: effectiveProvider }),
			});
			const body = (await res.json().catch(() => null)) as {
				authorizeUrl?: string;
				attemptId?: string;
				error?: string;
			} | null;
			if (!res.ok || !body?.authorizeUrl || !body?.attemptId) {
				setError(body?.error ?? `Failed to start OAuth (${res.status})`);
				return;
			}
			setAwaitingOAuth({ authorizeUrl: body.authorizeUrl, attemptId: body.attemptId });
			if (typeof window !== "undefined") {
				window.open(body.authorizeUrl, "_blank", "noopener,noreferrer");
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const cancelOAuth = async () => {
		if (!awaitingOAuth) return;
		setBusy(true);
		setError(null);
		try {
			const res = await fetch("/api/sync/oauth/cancel", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					provider: effectiveProvider,
					attemptId: awaitingOAuth.attemptId,
				}),
			});
			const body = (await res.json().catch(() => null)) as { error?: string } | null;
			if (!res.ok) {
				setError(body?.error ?? `Failed to cancel OAuth (${res.status})`);
				return;
			}
			setAwaitingOAuth(null);
			await loadSync();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const disconnect = async () => {
		setBusy(true);
		setError(null);
		try {
			const res = await fetch("/api/sync/disconnect", { method: "POST" });
			const body = (await res.json().catch(() => null)) as {
				error?: string;
				status?: SyncStatusSnapshot;
			} | null;
			if (!res.ok) {
				setError(body?.error ?? `Failed to disconnect (${res.status})`);
				return;
			}
			setAwaitingOAuth(null);
			if (body?.status) {
				setData((prev) => (prev ? { ...prev, status: body.status! } : prev));
			} else {
				await loadSync();
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const resolveConflict = async (choice: SyncResolutionChoice) => {
		setBusy(true);
		setError(null);
		try {
			const res = await fetch("/api/sync/resolve", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ choice }),
			});
			const body = (await res.json().catch(() => null)) as {
				error?: string;
				status?: SyncStatusSnapshot;
			} | null;
			if (!res.ok) {
				if (body?.status) {
					setData((prev) => (prev ? { ...prev, status: body.status! } : prev));
				}
				setError(body?.error ?? `Failed to resolve conflict (${res.status})`);
				return;
			}
			if (body?.status) {
				setData((prev) => (prev ? { ...prev, status: body.status! } : prev));
			} else {
				await loadSync();
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const triggerSyncNow = async (direction: "auto" | "push" | "pull") => {
		setBusy(true);
		setError(null);
		try {
			const res = await fetch("/api/sync/now", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ direction }),
			});
			const body = (await res.json().catch(() => null)) as {
				error?: string;
				status?: SyncStatusSnapshot;
			} | null;
			if (!res.ok) {
				if (body?.status) {
					setData((prev) => (prev ? { ...prev, status: body.status! } : prev));
				}
				setError(body?.error ?? `Sync failed (${res.status})`);
				return;
			}
			if (body?.status) {
				setData((prev) => (prev ? { ...prev, status: body.status! } : prev));
			} else {
				await loadSync();
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const isSyncing = status?.phase === "syncing" || status?.phase === "restoring";
	const shadowedByEnv = Boolean(credentials?.shadowedByEnv || status?.auth.shadowedByEnv);
	const hasStoredCreds = Boolean(credentials?.clientId || credentials?.hasClientSecret || status?.auth.configured);
	const canRunManualSync = Boolean(status?.auth.connected) && !busy && !isSyncing;

	return (
		<div className="flex flex-col gap-3" data-testid="sync-section">
			{error && (
				<p
					role="alert"
					data-testid="sync-error"
					className="rounded-sm border border-error/40 px-3 py-2 text-xs text-error"
				>
					{error}
				</p>
			)}

			{status?.phase === "needs_resolution" && (
				<div
					role="alert"
					data-testid="sync-conflict-banner"
					className="flex flex-col gap-2 rounded-sm border border-warning/50 bg-warning/10 px-3 py-2.5 text-xs"
				>
					<p className="font-medium text-foreground">
						Sync conflict: this device and Google Drive both have data. Choose which copy to keep.
					</p>
					<div className="flex flex-wrap gap-2">
						<Button
							type="button"
							size="xs"
							variant="outline"
							disabled={busy}
							data-testid="sync-resolve-remote"
							onClick={() => void resolveConflict("use_remote")}
						>
							Restore from Google Drive
						</Button>
						<Button
							type="button"
							size="xs"
							variant="outline"
							disabled={busy}
							data-testid="sync-resolve-local"
							onClick={() => void resolveConflict("use_local")}
						>
							Keep this device &amp; overwrite Drive
						</Button>
					</div>
				</div>
			)}

			{status?.restartRequired && (
				<div
					role="status"
					data-testid="sync-restart-notice"
					className="rounded-sm border border-border bg-muted/40 px-3 py-2 text-xs text-foreground"
				>
					Restart LearnHarness to finish applying restored settings or plugins.
				</div>
			)}

			{status?.pendingPluginApprovals && status.pendingPluginApprovals.length > 0 && (
				<div
					role="status"
					data-testid="sync-plugin-approvals-notice"
					className="rounded-sm border border-border bg-muted/40 px-3 py-2 text-xs text-foreground"
				>
					<p className="font-medium">Restored community plugins require approval</p>
					<p className="mt-1 text-muted-foreground">
						These synced community plugins remain disabled until you review and enable them in Community plugins:
					</p>
					<ul className="mt-1 list-disc pl-4 text-muted-foreground">
						{status.pendingPluginApprovals.map((plugin) => (
							<li key={plugin.id}>
								<span className="font-ui text-foreground">{plugin.id}</span> ({plugin.revision})
							</li>
						))}
					</ul>
				</div>
			)}

			<SettingsGroup label="Provider" testid="sync-group-provider">
				<SettingsRow label="Cloud provider" testid="sync-row-provider">
					<ThinSelect
						value={effectiveProvider}
						ariaLabel="Cloud provider"
						testid="sync-provider-select"
						disabled={busy}
						onChange={(next) =>
							void writeSyncSettings({
								enabled: effectiveEnabled,
								provider: next as SyncProviderId,
								autoSync: effectiveAutoSync,
							})
						}
					>
						{providers.map((p) => (
							<option key={p.id} value={p.id}>
								{p.label}
							</option>
						))}
					</ThinSelect>
				</SettingsRow>
			</SettingsGroup>

			<SettingsGroup label="OAuth credentials" testid="sync-group-credentials">
				<p className="text-xs text-muted-foreground" data-testid="sync-oauth-setup-note">
					Create a Google Cloud OAuth 2.0 Client ID (Desktop app) with the Google Drive API enabled.
				</p>
				{shadowedByEnv && (
					<p
						className="text-xs text-muted-foreground"
						data-testid="sync-env-shadowed-notice"
					>
						Environment variables are currently overriding saved credentials.
					</p>
				)}
				<SettingsRow
					label="Client ID"
					hint={credentials?.clientId ? `Saved: ${credentials.clientId}` : undefined}
					testid="sync-row-client-id"
				>
					<input
						type="text"
						value={clientIdDraft}
						onChange={(e) => setClientIdDraft(e.target.value)}
						placeholder={credentials?.clientId ?? "Google OAuth Client ID"}
						aria-label="Client ID"
						data-testid="sync-client-id-input"
						disabled={busy}
						className="h-7 w-56 rounded-sm border border-border bg-background px-2 font-ui text-xs text-foreground outline-none placeholder:text-muted-foreground/60"
					/>
				</SettingsRow>
				<SettingsRow
					label="Client Secret"
					hint={credentials?.hasClientSecret ? "Saved (masked)" : "Optional for Desktop clients"}
					testid="sync-row-client-secret"
				>
					<input
						type="password"
						value={clientSecretDraft}
						onChange={(e) => setClientSecretDraft(e.target.value)}
						placeholder={credentials?.hasClientSecret ? "••••••••" : "Client Secret"}
						aria-label="Client Secret"
						data-testid="sync-client-secret-input"
						disabled={busy}
						className="h-7 w-56 rounded-sm border border-border bg-background px-2 font-ui text-xs text-foreground outline-none placeholder:text-muted-foreground/60"
					/>
				</SettingsRow>
				<div className="flex items-center justify-end gap-2 pt-1">
					{hasStoredCreds && (
						<Button
							type="button"
							size="xs"
							variant="outline"
							disabled={busy}
							data-testid="sync-clear-credentials"
							onClick={() => void clearCredentials()}
						>
							Clear credentials
						</Button>
					)}
					<Button
						type="button"
						size="xs"
						disabled={busy || !clientIdDraft.trim()}
						data-testid="sync-save-credentials"
						onClick={() => void saveCredentials()}
					>
						Save credentials
					</Button>
				</div>
			</SettingsGroup>

			<SettingsGroup label="Account" testid="sync-group-account">
				{awaitingOAuth ? (
					<SettingsRow
						label="Awaiting Google sign-in"
						hint={
							<a
								href={awaitingOAuth.authorizeUrl}
								target="_blank"
								rel="noopener noreferrer"
								data-testid="sync-oauth-fallback-link"
								className="underline-offset-2 hover:text-foreground hover:underline"
							>
								Open Google sign-in in browser
							</a>
						}
						testid="sync-row-oauth-awaiting"
					>
						<Button
							type="button"
							size="xs"
							variant="outline"
							disabled={busy}
							data-testid="sync-oauth-cancel"
							onClick={() => void cancelOAuth()}
						>
							Cancel
						</Button>
					</SettingsRow>
				) : status?.auth.connected ? (
					<SettingsRow
						label={status.auth.accountEmail ?? "Connected"}
						hint={status.auth.accountName && status.auth.accountName !== status.auth.accountEmail ? status.auth.accountName : "Google Drive linked"}
						testid="sync-row-account"
					>
						<Button
							type="button"
							size="xs"
							variant="outline"
							disabled={busy}
							data-testid="sync-disconnect"
							onClick={() => void disconnect()}
						>
							Disconnect
						</Button>
					</SettingsRow>
				) : (
					<SettingsRow
						label="Google Drive account"
						hint={
							status?.auth.configured
								? "Not connected"
								: loading
									? "Loading…"
									: "Save OAuth credentials first"
						}
						testid="sync-row-account"
					>
						<Button
							type="button"
							size="xs"
							disabled={busy || !status?.auth.configured}
							data-testid="sync-connect"
							onClick={() => void startOAuth()}
						>
							Connect
						</Button>
					</SettingsRow>
				)}
			</SettingsGroup>

			<SettingsGroup label="Sync" testid="sync-group-status">
				<SettingsRow label="Enable sync" testid="sync-row-enabled">
					<Toggle
						checked={effectiveEnabled}
						label="Enable sync"
						disabled={busy}
						onChange={(next) =>
							void writeSyncSettings({
								enabled: next,
								provider: effectiveProvider,
								autoSync: effectiveAutoSync,
							})
						}
					/>
				</SettingsRow>
				<SettingsRow
					label="Auto-sync changes"
					hint="Automatically upload and pull changes in the background"
					testid="sync-row-auto-sync"
				>
					<Toggle
						checked={effectiveAutoSync}
						label="Auto-sync changes"
						disabled={busy}
						onChange={(next) =>
							void writeSyncSettings({
								enabled: effectiveEnabled,
								provider: effectiveProvider,
								autoSync: next,
							})
						}
					/>
				</SettingsRow>
				<SettingsRow
					label="Status"
					hint={
						<span className="flex flex-col gap-0.5" data-testid="sync-status-details">
							<span>
								State: {status?.phase ?? (loading ? "loading" : "idle")} · Last synced:{" "}
								{formatSyncTimestamp(status?.lastSyncedAt)}
								{status?.pendingChanges !== undefined
									? ` · ${status.pendingChanges} file${status.pendingChanges === 1 ? "" : "s"} pending`
									: ""}
							</span>
							{status?.lastError && (
								<span className="text-error" data-testid="sync-last-error">
									{status.lastError}
								</span>
							)}
						</span>
					}
					testid="sync-row-status"
				>
					<div className="flex flex-wrap items-center justify-end gap-1.5" data-testid="sync-manual-actions">
						<Button
							type="button"
							size="xs"
							disabled={!canRunManualSync}
							data-testid="sync-now"
							onClick={() => void triggerSyncNow("auto")}
						>
							Sync now
						</Button>
						<Button
							type="button"
							size="xs"
							variant="outline"
							disabled={!canRunManualSync}
							data-testid="sync-backup-local"
							onClick={() => void triggerSyncNow("push")}
						>
							Backup local to Drive
						</Button>
						<Button
							type="button"
							size="xs"
							variant="outline"
							disabled={!canRunManualSync}
							data-testid="sync-restore-remote"
							onClick={() => void triggerSyncNow("pull")}
						>
							Restore from Drive
						</Button>
					</div>
				</SettingsRow>
			</SettingsGroup>
		</div>
	);
}
