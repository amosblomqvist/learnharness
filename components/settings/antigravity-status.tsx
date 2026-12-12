"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
	ANTIGRAVITY_MINIMUM_ACCOUNT_STATUS_CLI_VERSION,
	ANTIGRAVITY_PROVIDER,
	CUSTOM_PROVIDER,
	type AntigravityInstallProgress,
	type AntigravityRuntimeSource,
	type AntigravitySettings,
	type AntigravityStatus,
	type UserSettings,
} from "@/src/core";
import { notifySettingsSaved, useSettingsSaved } from "@/components/settings-signal";
import { ANTIGRAVITY_USAGE_PLACEHOLDER, antigravityUsageParts } from "@/components/usage-format";
import { Button } from "@/components/ui/button";
import { AntigravityRiskDetails } from "./antigravity-risk-details";
import { ConnectionDialog, ConnectionFooter } from "./connection-controls";
import { SettingsMenuTrigger, SettingsRow, Toggle } from "./controls";
import { ModelMenuList } from "./model-menu";
import { MenuShell } from "@/components/menu-shell";
import { useModelCatalog } from "@/components/model-catalog";
import { prettyModel } from "@/components/usage-format";

// Display hints only: a loaded snapshot still supplies its own groups and windows.
const ANTIGRAVITY_UNLOADED_USAGE_LINE = ["Gemini Models", "Claude and GPT models"]
	.map((group) => `${group}: ${ANTIGRAVITY_USAGE_PLACEHOLDER}`)
	.join(" | ");

function AntigravityTermsNotice({ className, testId }: { className: string; testId: string }) {
	return (
		<p data-testid={testId} className={className}>
			For personal single-user use (no multi-user account sharing). Subject to the{" "}
			<a
				href="https://antigravity.google/terms"
				target="_blank"
				rel="noreferrer"
				className="underline underline-offset-2 hover:text-foreground"
			>
				Google Antigravity Terms of Service
			</a>{" "}
			(including Interactions data handling) and, when selecting Claude models, the{" "}
			<a
				href="https://www.anthropic.com/legal/commercial-terms"
				target="_blank"
				rel="noreferrer"
				className="underline underline-offset-2 hover:text-foreground"
			>
				Anthropic Commercial Terms
			</a>
			.
		</p>
	);
}

export function antigravitySourceLabel(source: AntigravityRuntimeSource): string {
	switch (source) {
		case "managed":
			return "Legacy runtime";
		case "cli":
			return "System CLI";
		case "custom":
			return "Custom path";
		case "env":
			return "Env override";
	}
}

export function antigravityInstallPhaseLabel(install: AntigravityInstallProgress): string {
	switch (install.phase) {
		case "downloading":
			return "Installing CLI…";
		case "validating":
			return "Validating ACP runtime…";
		case "installed":
			return "Installed";
		case "error":
			return install.error || "Installation failed";
		default:
			return "";
	}
}

export function antigravityStatusLabel(status: AntigravityStatus | null): string {
	if (!status) return "Status could not be checked";
	if (status.busy) return "Installing CLI…";
	if (status.updates?.busy) return "Checking for CLI updates…";
	switch (status.state) {
		case "ready": {
			const ready = status.auth.signedIn && !status.models?.discovering && (status.models?.count ?? 0) > 0;
			const label = ready ? "Ready" : "CLI installed";
			return status.version ? `${label} v${status.version}` : label;
		}
		case "update-required":
			return status.version
				? `Version ${status.version} · update required (v${status.minimumCliVersion}+)`
				: `Update required (v${status.minimumCliVersion}+)`;
		case "error":
			return "Runtime unavailable";
		case "not-installed":
		default:
			return "Not installed";
	}
}

function isValidAntigravityStatus(value: unknown): value is AntigravityStatus {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const v = value as Record<string, unknown>;
	if (typeof v.enabled !== "boolean") return false;
	if (!["not-installed", "ready", "update-required", "error"].includes(String(v.state))) return false;
	if (v.source !== null && !["env", "custom", "managed", "cli"].includes(String(v.source))) {
		return false;
	}
	if (v.version !== null && typeof v.version !== "string") return false;
	if (typeof v.managedInstalled !== "boolean" || typeof v.busy !== "boolean") return false;
	if (!v.install || typeof v.install !== "object") return false;
	const install = v.install as Record<string, unknown>;
	if (
		!["idle", "downloading", "validating", "installed", "error"].includes(
			String(install.phase),
		)
	) {
		return false;
	}
	if (!v.auth || typeof v.auth !== "object" || Array.isArray(v.auth)) return false;
	const auth = v.auth as Record<string, unknown>;
	if (typeof auth.signedIn !== "boolean") return false;
	if (auth.accountEmail != null && typeof auth.accountEmail !== "string") return false;
	if (
		!["idle", "starting", "waiting", "verifying", "succeeded", "failed", "cancelled"].includes(
			String(auth.phase),
		)
	) {
		return false;
	}
	return true;
}

export function AntigravityInstallationStatus() {
	const [enabled, setEnabled] = useState(false);
	const [autoUpdate, setAutoUpdate] = useState(true);
	const [disableTelemetry, setDisableTelemetry] = useState(true);
	const [ackContextPreloading, setAckContextPreloading] = useState(false);
	const [autoRetryEmptyResponses, setAutoRetryEmptyResponses] = useState(false);
	const [allowBackgroundUse, setAllowBackgroundUse] = useState(false);
	const [allowPluginInference, setAllowPluginInference] = useState(false);
	const [compactionModel, setCompactionModel] = useState<AntigravitySettings["compactionModel"]>();
	const [binaryPath, setBinaryPath] = useState("");
	const [draftPath, setDraftPath] = useState("");
	const [loaded, setLoaded] = useState(false);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [status, setStatus] = useState<AntigravityStatus | null>(null);
	const [checking, setChecking] = useState(false);
	const [mutating, setMutating] = useState(false);
	const [authMutating, setAuthMutating] = useState(false);
	const [modelsRefreshing, setModelsRefreshing] = useState(false);
	const [callbackDraft, setCallbackDraft] = useState("");
	const [copied, setCopied] = useState(false);
	const [signInTermsOpen, setSignInTermsOpen] = useState(false);
	const [riskInfoOpen, setRiskInfoOpen] = useState(false);
	const [riskDetailsOpen, setRiskDetailsOpen] = useState(false);

	const request = useRef<AbortController | null>(null);
	const settingsRead = useRef<AbortController | null>(null);
	const settingsWrite = useRef<AbortController | null>(null);
	const actionControllerRef = useRef<AbortController | null>(null);
	const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const openedAttemptRef = useRef<string | null>(null);
	const previousStatus = useRef<AntigravityStatus | null>(null);
	const binaryPathRef = useRef("");
	const pollFailuresRef = useRef(0);
	const statusRef = useRef<AntigravityStatus | null>(null);
	const mountedRef = useRef(true);
	const generationRef = useRef(0);

	const applyStatus = useCallback((nextStatus: AntigravityStatus) => {
		pollFailuresRef.current = 0;
		statusRef.current = nextStatus;
		setStatus(nextStatus);
		const previous = previousStatus.current;
		previousStatus.current = nextStatus;
		if (
			previous &&
			(previous.auth.signedIn !== nextStatus.auth.signedIn ||
				previous.models?.updatedAt !== nextStatus.models?.updatedAt)
		) {
			notifySettingsSaved("antigravity");
		}
	}, []);

	const clearPoll = useCallback(() => {
		if (pollTimer.current !== null) {
			clearTimeout(pollTimer.current);
			pollTimer.current = null;
		}
	}, []);

	const openAuthBrowser = useCallback((attemptId: string | null, authUrl: string | null) => {
		if (!attemptId || !authUrl) return;
		if (openedAttemptRef.current === attemptId) return;
		openedAttemptRef.current = attemptId;
		try {
			if (typeof window !== "undefined" && typeof window.open === "function") {
				window.open(authUrl, "_blank", "noopener,noreferrer");
			}
		} catch {
			// Manual Open link / Copy link remains available in UI
		}
	}, []);

	const read = useCallback(async (markUnloaded = false) => {
		settingsRead.current?.abort();
		const controller = new AbortController();
		settingsRead.current = controller;
		if (markUnloaded) setLoaded(false);
		try {
			const response = await fetch("/api/settings", { cache: "no-store", signal: controller.signal });
			if (!response.ok) throw new Error("settings unavailable");
			const body = (await response.json()) as { settings: UserSettings | null };
			if (!controller.signal.aborted) {
				const nextEnabled = body.settings?.antigravity?.enabled === true;
				const nextBinaryPath = body.settings?.antigravity?.binaryPath ?? "";
				const prevBinaryPath = binaryPathRef.current;
				binaryPathRef.current = nextBinaryPath;
				setEnabled(nextEnabled);
				setAutoUpdate(body.settings?.antigravity?.autoUpdate !== false);
				setDisableTelemetry(body.settings?.antigravity?.disableTelemetry !== false);
				setAckContextPreloading(body.settings?.antigravity?.ackContextPreloading === true);
				setAutoRetryEmptyResponses(body.settings?.antigravity?.autoRetryEmptyResponses === true);
				setAllowBackgroundUse(body.settings?.antigravity?.allowBackgroundUse === true);
				setAllowPluginInference(body.settings?.antigravity?.allowPluginInference === true);
				setCompactionModel(body.settings?.antigravity?.compactionModel);
				setBinaryPath(nextBinaryPath);
				setDraftPath((prev) => (markUnloaded || prev === prevBinaryPath ? nextBinaryPath : prev));
				setLoaded(true);
				setError(null);
			}
		} catch {
			if (!controller.signal.aborted) setError("Could not load Antigravity settings.");
		}
	}, []);

	useEffect(() => {
		mountedRef.current = true;
		void read(true);
		return () => {
			mountedRef.current = false;
			generationRef.current += 1;
			settingsRead.current?.abort();
			settingsWrite.current?.abort();
			actionControllerRef.current?.abort();
			clearPoll();
			if (copiedTimer.current !== null) clearTimeout(copiedTimer.current);
		};
	}, [read, clearPoll]);

	useSettingsSaved((section) => {
		if (section === "antigravity") void read(false);
	});

	const refresh = useCallback(
		async (silent = false, forceRefresh = false) => {
			if (!enabled) return;
			if (!silent) pollFailuresRef.current = 0;
			request.current?.abort();
			const controller = new AbortController();
			request.current = controller;
			if (!silent) setChecking(true);
			try {
				const response = await fetch("/api/antigravity", {
					cache: "no-store",
					signal: controller.signal,
					headers: {
						"x-learnharness-antigravity": "1",
						...(forceRefresh ? { "x-learnharness-antigravity-refresh": "1" } : {}),
					},
				});
				if (!response.ok) throw new Error("status unavailable");
				const value: unknown = await response.json();
				if (!isValidAntigravityStatus(value)) throw new Error("invalid status");
				if (!controller.signal.aborted && mountedRef.current) {
					applyStatus(value);
					setError(null);
				}
			} catch {
				if (controller.signal.aborted || !mountedRef.current) return;
				if (!silent || statusRef.current === null) {
					statusRef.current = null;
					setStatus(null);
					return;
				}
				const failures = pollFailuresRef.current + 1;
				pollFailuresRef.current = failures;
				if (failures >= 3) {
					setError("Could not refresh Antigravity status.");
					return;
				}
				clearPoll();
				pollTimer.current = setTimeout(() => {
					void refresh(true);
				}, 600 * failures);
			} finally {
				if (!controller.signal.aborted && !silent && mountedRef.current) setChecking(false);
			}
		},
		[enabled, applyStatus, clearPoll],
	);

	useEffect(() => {
		if (enabled) {
			void refresh();
		} else {
			generationRef.current += 1;
			clearPoll();
			request.current?.abort();
			actionControllerRef.current?.abort();
			pollFailuresRef.current = 0;
			statusRef.current = null;
			setStatus(null);
			setChecking(false);
			setMutating(false);
			setAuthMutating(false);
			setModelsRefreshing(false);
			setRiskInfoOpen(false);
			setRiskDetailsOpen(false);
			previousStatus.current = null;
		}
		return () => {
			clearPoll();
			request.current?.abort();
		};
	}, [enabled, refresh, clearPoll]);

	const authInFlight =
		status?.auth.phase === "starting" ||
		status?.auth.phase === "waiting" ||
		status?.auth.phase === "verifying";

	useEffect(() => {
		if (status?.auth.phase === "waiting" && status.auth.authUrl) {
			openAuthBrowser(status.auth.attemptId, status.auth.authUrl);
		}
		if (!authInFlight) {
			setCallbackDraft("");
			setCopied(false);
		}
	}, [status?.auth.phase, status?.auth.attemptId, status?.auth.authUrl, authInFlight, openAuthBrowser]);

	useEffect(() => {
		if (pollFailuresRef.current > 0) return;
		clearPoll();
		if (
			!enabled ||
			(!status?.busy && !status?.updates?.busy && !authInFlight && !status?.models?.discovering)
		) return;
		pollTimer.current = setTimeout(() => {
			void refresh(true);
		}, 300);
		return clearPoll;
	}, [enabled, status, authInFlight, refresh, clearPoll]);

	const saveSettings = async (
		nextEnabled: boolean,
		nextBinaryPath: string,
		nextAutoUpdate = autoUpdate,
		nextDisableTelemetry = disableTelemetry,
		nextAllowBackgroundUse = allowBackgroundUse,
		nextAckContextPreloading = ackContextPreloading,
		nextAllowPluginInference = allowPluginInference,
		nextAutoRetryEmptyResponses = autoRetryEmptyResponses,
		// null = follow the cheap slot (undefined would keep the current pick).
		nextCompactionModel: AntigravitySettings["compactionModel"] | null = compactionModel,
	): Promise<boolean> => {
		const controller = new AbortController();
		settingsWrite.current = controller;
		settingsRead.current?.abort();
		if (!nextEnabled) {
			generationRef.current += 1;
			clearPoll();
			request.current?.abort();
			actionControllerRef.current?.abort();
		}
		setSaving(true);
		setError(null);
		const trimmedPath = nextBinaryPath.trim();
		const payload = {
			enabled: nextEnabled,
			autoUpdate: nextAutoUpdate,
			disableTelemetry: nextDisableTelemetry,
			ackContextPreloading: nextAckContextPreloading,
			autoRetryEmptyResponses: nextAutoRetryEmptyResponses,
			allowBackgroundUse: nextAllowBackgroundUse,
			allowPluginInference: nextAllowPluginInference,
			...(nextCompactionModel ? { compactionModel: nextCompactionModel } : {}),
			...(trimmedPath ? { binaryPath: trimmedPath } : {}),
		};
		try {
			const response = await fetch("/api/settings/antigravity", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(payload),
				signal: controller.signal,
			});
			if (!response.ok) throw new Error("settings write failed");
			const body = (await response.json()) as { settings: UserSettings };
			if (typeof body.settings?.antigravity?.enabled !== "boolean") {
				throw new Error("invalid settings response");
			}
			if (!controller.signal.aborted) {
				const savedPath = body.settings.antigravity.binaryPath ?? "";
				binaryPathRef.current = savedPath;
				setEnabled(body.settings.antigravity.enabled);
				setAutoUpdate(body.settings.antigravity.autoUpdate !== false);
				setDisableTelemetry(body.settings.antigravity.disableTelemetry !== false);
				setAckContextPreloading(body.settings.antigravity.ackContextPreloading === true);
				setAutoRetryEmptyResponses(body.settings.antigravity.autoRetryEmptyResponses === true);
				setAllowBackgroundUse(body.settings.antigravity.allowBackgroundUse === true);
				setAllowPluginInference(body.settings.antigravity.allowPluginInference === true);
				setCompactionModel(body.settings.antigravity.compactionModel);
				setBinaryPath(savedPath);
				setDraftPath(savedPath);
				notifySettingsSaved("antigravity");
			}
			return true;
		} catch {
			if (!controller.signal.aborted) setError("Could not save Antigravity settings.");
			return false;
		} finally {
			if (!controller.signal.aborted) setSaving(false);
		}
	};

	const changeCli = async (path: "install" | "update", method: "POST" | "DELETE", fallbackError: string) => {
		if (!enabled || cliActionsDisabled) return;
		clearPoll();
		request.current?.abort();
		actionControllerRef.current?.abort();
		const controller = new AbortController();
		actionControllerRef.current = controller;
		const gen = generationRef.current;
		setMutating(true);
		setError(null);
		try {
			const response = await fetch(`/api/antigravity/${path}`, {
				method,
				signal: controller.signal,
				headers: { "x-learnharness-antigravity": "1" },
			});
			if (!response.ok) {
				const errBody = (await response.json().catch(() => ({}))) as { error?: string };
				throw new Error(errBody.error ?? fallbackError);
			}
			const value: unknown = await response.json();
			if (!mountedRef.current || controller.signal.aborted || gen !== generationRef.current) return;
			if (isValidAntigravityStatus(value)) applyStatus(value);
			else await refresh(false, false);
		} catch (err) {
			if (!mountedRef.current || controller.signal.aborted || gen !== generationRef.current) return;
			setError(err instanceof Error ? err.message : fallbackError);
		} finally {
			if (mountedRef.current && gen === generationRef.current) setMutating(false);
		}
	};

	const sendAuthAction = async (payload: Record<string, unknown>, fallbackError: string) => {
		if (!enabled || authMutating) return;
		clearPoll();
		request.current?.abort();
		actionControllerRef.current?.abort();
		const controller = new AbortController();
		actionControllerRef.current = controller;
		const gen = generationRef.current;
		setAuthMutating(true);
		setError(null);
		try {
			const response = await fetch("/api/antigravity/auth", {
				method: "POST",
				signal: controller.signal,
				headers: {
					"Content-Type": "application/json",
					"x-learnharness-antigravity": "1",
				},
				body: JSON.stringify(payload),
			});
			if (!response.ok) {
				const errBody = (await response.json().catch(() => ({}))) as { error?: string };
				throw new Error(errBody.error ?? fallbackError);
			}
			const value: unknown = await response.json();
			if (!mountedRef.current || controller.signal.aborted || gen !== generationRef.current) return;
			if (isValidAntigravityStatus(value)) {
				applyStatus(value);
				if (value.auth.phase === "waiting" && value.auth.authUrl) {
					openAuthBrowser(value.auth.attemptId, value.auth.authUrl);
				}
			} else {
				await refresh(false, false);
			}
		} catch (err) {
			if (!mountedRef.current || controller.signal.aborted || gen !== generationRef.current) return;
			setError(err instanceof Error ? err.message : fallbackError);
		} finally {
			if (mountedRef.current && gen === generationRef.current) setAuthMutating(false);
		}
	};

	const refreshModels = async () => {
		if (!enabled || modelsRefreshing || authMutating) return;
		clearPoll();
		request.current?.abort();
		actionControllerRef.current?.abort();
		const controller = new AbortController();
		actionControllerRef.current = controller;
		const gen = generationRef.current;
		setModelsRefreshing(true);
		setError(null);
		try {
			const response = await fetch("/api/antigravity/models", {
				method: "POST",
				signal: controller.signal,
				headers: { "x-learnharness-antigravity": "1" },
			});
			if (!response.ok) {
				const errBody = (await response.json().catch(() => ({}))) as Record<string, unknown>;
				if (!mountedRef.current || controller.signal.aborted || gen !== generationRef.current) return;
				if (isValidAntigravityStatus(errBody)) {
					applyStatus(errBody);
				}
				throw new Error(
					typeof errBody.error === "string" ? errBody.error : "Could not refresh Antigravity models.",
				);
			}
			const value: unknown = await response.json();
			if (!mountedRef.current || controller.signal.aborted || gen !== generationRef.current) return;
			if (isValidAntigravityStatus(value)) {
				applyStatus(value);
			} else {
				await refresh(false, false);
			}
		} catch (err) {
			if (!mountedRef.current || controller.signal.aborted || gen !== generationRef.current) return;
			setError(err instanceof Error ? err.message : "Could not refresh Antigravity models.");
		} finally {
			if (mountedRef.current && gen === generationRef.current) setModelsRefreshing(false);
		}
	};

	const copyAuthLink = async (authUrl: string) => {
		try {
			if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
				throw new Error("Clipboard unavailable");
			}
			await navigator.clipboard.writeText(authUrl);
			if (!mountedRef.current) return;
			setCopied(true);
			if (copiedTimer.current !== null) clearTimeout(copiedTimer.current);
			copiedTimer.current = setTimeout(() => {
				if (mountedRef.current) setCopied(false);
			}, 2000);
		} catch {
			if (mountedRef.current) setError("Could not copy sign-in link to clipboard.");
		}
	};

	const busy = checking || mutating || status?.busy === true || status?.updates?.busy === true;
	const cliActionsDisabled =
		busy || saving || authInFlight || authMutating || modelsRefreshing || status?.models?.discovering === true;
	const needsInstall =
		status !== null &&
		status.state !== "error" &&
		!status.updates?.eligible &&
		!binaryPath &&
		(status.source === null || status.source === "managed");
	const canInstall = needsInstall && status?.canInstallOfficialCli === true;
	const showUpdateSettings = canInstall || status?.updates?.eligible;
	const showInstallProgress =
		status !== null &&
		["downloading", "validating"].includes(status.install.phase);
	const showSignIn =
		status !== null && !status.auth.signedIn && (status.state === "ready" || authInFlight);

	useEffect(() => {
		if (!enabled || !showSignIn || authInFlight) {
			setSignInTermsOpen(false);
		}
	}, [enabled, showSignIn, authInFlight]);
	const showStatusRetry = !status || status.state === "error" || (needsInstall && !canInstall);
	const usageGroups = status?.auth.signedIn && status.auth.accountEmail && status.usage?.length ? status.usage : null;
	const usageNeedsNewerCli = status?.auth.signedIn === true && status.usageUnavailableReason === "cli-version";
	const showCheckUsage = Boolean(status?.auth.signedIn && status.state === "ready" && !showStatusRetry && !usageNeedsNewerCli);
	const showUpdateAction = status?.state === "update-required" || Boolean(status?.updates?.error);
	const showMissingModelsRetry =
		status?.auth.signedIn && status.state === "ready" && ((status.models?.count ?? 0) === 0 || Boolean(status.models?.error));

	const hasUsageOptions = ackContextPreloading || autoRetryEmptyResponses || allowBackgroundUse || allowPluginInference;

	const checkAgainButton = (
		<Button
			type="button"
			size="xs"
			variant="outline"
			className="cursor-pointer disabled:cursor-not-allowed"
			disabled={busy}
			onClick={() => void refresh(false, true)}
			data-testid="antigravity-check-again"
		>
			Check CLI status
		</Button>
	);
	const checkUsageButton = showCheckUsage && (
		<Button
			type="button"
			size="xs"
			variant="outline"
			className="cursor-pointer disabled:cursor-not-allowed"
			disabled={cliActionsDisabled}
			onClick={() => void refresh(false, true)}
			data-testid="antigravity-check-usage"
		>
			Refresh usage
		</Button>
	);
	const updateButton = status?.updates?.eligible && (
		<Button
			type="button"
			size="xs"
			variant="outline"
			className="cursor-pointer disabled:cursor-not-allowed"
			disabled={cliActionsDisabled}
			onClick={() => void changeCli("update", "POST", "Could not start the Antigravity CLI update.")}
			data-testid="antigravity-update"
		>
			Update CLI
		</Button>
	);
	const refreshModelsButton = status?.auth.signedIn && (
		<Button
			type="button"
			size="xs"
			variant="outline"
			className="cursor-pointer disabled:cursor-not-allowed"
			disabled={
				authMutating || modelsRefreshing || status.models?.discovering ||
				busy || status.state !== "ready"
			}
			onClick={() => void refreshModels()}
			data-testid="antigravity-refresh-models"
		>
			{modelsRefreshing || status.models?.discovering
				? "Refreshing model list…"
				: "Refresh model list"}
		</Button>
	);

	return (
		<div className="space-y-2" data-testid="antigravity-installation">
			<div className="flex items-center gap-3">
				<span className="font-prose text-(length:--lh-prose-size) text-foreground">
					Antigravity <span className="text-xs text-muted-foreground">(beta)</span>
				</span>
				<Toggle
					label="Antigravity"
					checked={enabled}
					disabled={!loaded || saving}
					onChange={(next) => void saveSettings(next, binaryPath)}
				/>
			</div>
			{error && (
				<p role="alert" className="text-xs text-error">
					{error}
				</p>
			)}
			{enabled && (
				<>
					<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
						<span role="status">
							{checking && !status?.busy && !status?.updates?.busy ? "Checking…" : antigravityStatusLabel(status)}
						</span>
						{status?.auth.signedIn && (
							<>
								<span data-testid="antigravity-auth-status" className="min-w-0 break-all">
									Signed in with Google account{status.auth.accountEmail ? ` ${status.auth.accountEmail}` : ""}
								</span>
								<span data-testid="antigravity-models-summary" aria-live="polite">
									{status.models?.discovering || modelsRefreshing
										? "Loading Antigravity models…"
										: status.models && status.models.count > 0
											? `${status.models.count} ${status.models.count === 1 ? "model" : "models"} available`
											: "No models available"}
								</span>
							</>
						)}
						{showStatusRetry && checkAgainButton}
						{showUpdateAction && updateButton}
						{showMissingModelsRetry && refreshModelsButton}
						{canInstall && !status?.busy && (
							<Button
								type="button"
								size="xs"
								variant="default"
								className="cursor-pointer disabled:cursor-not-allowed"
								disabled={cliActionsDisabled}
								onClick={() => void changeCli("install", "POST", "Could not start Antigravity CLI installation.")}
								data-testid="antigravity-install"
							>
								Install CLI
							</Button>
						)}
					</div>
					{(checkUsageButton || usageGroups || usageNeedsNewerCli) && (
						<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
							<span data-testid="antigravity-usage" className="min-w-0 text-xs text-muted-foreground tabular-nums">
								{usageNeedsNewerCli
									? `Account email and remaining usage require Antigravity CLI ${ANTIGRAVITY_MINIMUM_ACCOUNT_STATUS_CLI_VERSION} or newer. Chat is still available.`
									: usageGroups
									? usageGroups.map((group, index) => (
										<span key={group.name}>
											{index > 0 && " | "}
											{group.name}:{" "}
											{group.buckets.length === 0 ? "Usage unavailable" : antigravityUsageParts(group.buckets).map((part, partIndex) => (
												<span key={part.id}>
													{partIndex > 0 && " · "}
													{part.label} {part.percent}
												</span>
											))}
										</span>
									))
									: ANTIGRAVITY_UNLOADED_USAGE_LINE}
							</span>
							{checkUsageButton}
						</div>
					)}
					{needsInstall && !status?.busy && (
						<p className="text-xs text-muted-foreground">
							{canInstall
								? "Install Google’s official Antigravity CLI on the machine running LearnHarness."
								: "Install the Antigravity CLI on the machine running LearnHarness, or set its binary path under Advanced settings."}
						</p>
					)}

					{status?.auth.signedIn && status.models?.error && (
						<p role="alert" data-testid="antigravity-models-error" className="text-xs text-error">
							{status.models.error}
						</p>
					)}
					{showSignIn && status && (
						authInFlight ? (
							<div className="space-y-2">
								<div className="flex flex-wrap items-center gap-2">
									<span role="status" data-testid="antigravity-auth-status" className="text-xs text-muted-foreground">
										{status.auth.phase === "starting"
											? "Starting Google sign-in…"
											: status.auth.phase === "verifying"
												? "Completing sign-in…"
												: "Waiting for Google sign-in…"}
									</span>
									{status.auth.phase === "waiting" && status.auth.authUrl && (
										<>
											<a
												href={status.auth.authUrl}
												target="_blank"
												rel="noreferrer"
												data-testid="antigravity-auth-open"
												className="text-xs text-foreground underline underline-offset-2"
											>
												Open link ↗
											</a>
											<Button
												type="button"
												size="xs"
												variant="outline"
												className="cursor-pointer disabled:cursor-not-allowed"
												onClick={() => void copyAuthLink(status.auth.authUrl!)}
												data-testid="antigravity-auth-copy"
											>
												{copied ? "Copied" : "Copy link"}
											</Button>
										</>
									)}
									<Button
										type="button"
										size="xs"
										variant="ghost"
										className="cursor-pointer text-muted-foreground disabled:cursor-not-allowed"
										disabled={authMutating}
										onClick={() =>
											void sendAuthAction(
												{ action: "cancel", attemptId: status.auth.attemptId ?? undefined },
												"Could not cancel Google sign-in.",
											)
										}
										data-testid="antigravity-auth-cancel"
									>
										Cancel
									</Button>
								</div>
								{status.auth.phase === "waiting" && (
									<form
										className="flex flex-wrap items-center gap-2"
										onSubmit={(e) => {
											e.preventDefault();
											if (!callbackDraft.trim() || authMutating) return;
											void sendAuthAction(
												{
													action: "callback",
													callbackUrl: callbackDraft,
													attemptId: status.auth.attemptId ?? undefined,
												},
												"Invalid redirect URL.",
											);
										}}
									>
										<p className="w-full text-xs text-muted-foreground">
											The sign-in redirect goes to the machine running LearnHarness. If your browser
											is on another device, copy the full redirect URL from its address bar and paste it here.
										</p>
										<input
											type="text"
											value={callbackDraft}
											onChange={(e) => setCallbackDraft(e.target.value)}
											placeholder="Paste redirect URL (http://localhost:.../auth/callback)"
											aria-label="Paste redirect URL"
											data-testid="antigravity-auth-callback-input"
											disabled={authMutating}
											className="h-7 min-w-0 flex-1 rounded-sm border border-border bg-background px-2 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/50"
										/>
										<Button
											type="submit"
											size="xs"
											variant="outline"
											className="cursor-pointer disabled:cursor-not-allowed"
											disabled={authMutating || !callbackDraft.trim()}
											data-testid="antigravity-auth-callback-submit"
										>
											{authMutating ? "Submitting…" : "Submit redirect"}
										</Button>
									</form>
								)}
							</div>
						) : (
							<div className="space-y-1.5">
								<div className="flex flex-wrap items-center gap-2">
									<Button
										type="button"
										size="xs"
										variant="default"
										className="cursor-pointer disabled:cursor-not-allowed"
										disabled={authMutating || busy}
										onClick={() => setSignInTermsOpen(true)}
										data-testid="antigravity-sign-in"
									>
										{authMutating ? "Starting…" : "Sign in with Google"}
									</Button>
									<span role="status" data-testid="antigravity-auth-status" className="text-xs text-muted-foreground">
										Not signed in
									</span>
								</div>
								{status.auth.phase === "failed" && status.auth.error && (
									<p role="alert" data-testid="antigravity-auth-error" className="text-xs text-error">
										{status.auth.error}
									</p>
								)}
							</div>
						)
					)}

					{showInstallProgress && status && (
						<div className="space-y-1" data-testid="antigravity-install-progress">
							<p role="status" className="text-xs text-muted-foreground">
								{antigravityInstallPhaseLabel(status.install)}
							</p>
						</div>
					)}

					{!error && status?.error && (
						<p role="alert" data-testid="antigravity-status-error" className="text-xs text-error">
							{status.error}
						</p>
					)}

					{status?.updates?.error && (
						<p role="alert" className="text-xs text-error">{status.updates.error}</p>
					)}

					<p className="text-xs">
						<span data-testid="antigravity-risk-summary" className="text-warning">
							{hasUsageOptions ? "Risky usage options enabled. " : ""}
							Current risk of violating the Antigravity Terms of Service:{" "}
							{allowBackgroundUse ? "Moderate to high" : hasUsageOptions ? "Moderate" : "Low (not zero)"}.
						</span>
						<button
							type="button"
							data-testid="antigravity-risk-why"
							className="ml-1.5 cursor-pointer text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
							onClick={() => setRiskInfoOpen(true)}
						>
							Why?
						</button>
					</p>

					<details className="group/antigravity space-y-3">
						<summary className="cursor-pointer text-xs text-muted-foreground">
							Advanced settings
						</summary>
						<div data-testid="antigravity-advanced-options" className="ml-4 space-y-4">
							<AntigravityTermsNotice
								testId="antigravity-terms-notice"
								className="text-xs leading-relaxed text-muted-foreground"
							/>
							<section className="space-y-2">
								<h3 className="text-xs uppercase tracking-widest text-muted-foreground">CLI and connection</h3>
								<div className="flex flex-wrap items-center gap-2">
									{!showStatusRetry && checkAgainButton}
									{!showMissingModelsRetry && refreshModelsButton}
									{!showUpdateAction && updateButton}
									{status?.auth.signedIn && (
										<Button
											type="button"
											size="xs"
											variant="ghost"
											className="cursor-pointer text-muted-foreground hover:text-error disabled:cursor-not-allowed"
											disabled={authMutating || modelsRefreshing || busy}
											onClick={() => void sendAuthAction({ action: "logout" }, "Could not sign out of Antigravity.")}
											data-testid="antigravity-sign-out"
										>
											{authMutating ? "Signing out…" : "Sign out of Antigravity"}
										</Button>
									)}
									{status?.managedInstalled && (
										<Button
											type="button"
											size="xs"
											variant="ghost"
											className="cursor-pointer text-muted-foreground hover:text-error disabled:cursor-not-allowed"
											disabled={cliActionsDisabled}
											onClick={() => void changeCli("install", "DELETE", "Could not remove the legacy Antigravity runtime.")}
											data-testid="antigravity-remove"
										>
											Remove legacy runtime
										</Button>
									)}
								</div>
								{showUpdateSettings && (
									<SettingsRow
										label="Automatic CLI updates"
										hint={
											<>
												{autoUpdate && "Checks daily while LearnHarness is running."}
												{status?.updates?.lastSuccessAt && !status.updates.busy && !status.updates.error && (
													<span className="block">
														Last successful update check{" "}
														<time dateTime={status.updates.lastSuccessAt}>
															{new Date(status.updates.lastSuccessAt).toLocaleString()}
														</time>
													</span>
												)}
											</>
										}
									>
										<Toggle
											label="Automatic CLI updates"
											checked={autoUpdate}
											disabled={!loaded || saving}
											onChange={(next) => void saveSettings(enabled, binaryPath, next)}
										/>
									</SettingsRow>
								)}
								<SettingsRow
									label="Disable CLI telemetry"
									hint={
										<>
											Manage Google Interactions separately in Antigravity settings.
											{!disableTelemetry && (
												<span data-testid="antigravity-telemetry-warning" className="block text-warning">
													CLI telemetry may be sent to Google.
												</span>
											)}
										</>
									}
								>
									<Toggle
										label="Disable CLI telemetry"
										checked={disableTelemetry}
										disabled={!loaded || saving}
										onChange={(next) => void saveSettings(enabled, binaryPath, autoUpdate, next)}
									/>
								</SettingsRow>
								{status?.source && (
									<p className="text-xs text-muted-foreground">
										Runtime source: <span data-testid="antigravity-source">{antigravitySourceLabel(status.source)}</span>
									</p>
								)}
								<form
									className="flex flex-wrap items-center gap-2"
									onSubmit={(e) => {
										e.preventDefault();
										if (cliActionsDisabled || draftPath.trim() === binaryPath) return;
										void saveSettings(true, draftPath).then((ok) => {
											if (ok) void refresh();
										});
									}}
								>
									<input
										type="text"
										value={draftPath}
										onChange={(e) => setDraftPath(e.target.value)}
										placeholder="Optional custom binary path (e.g. /usr/local/bin/agy)"
										aria-label="Antigravity custom binary path"
										data-testid="antigravity-binary-path"
										disabled={cliActionsDisabled}
										className="h-7 min-w-0 flex-1 rounded-sm border border-border bg-background px-2 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/50"
									/>
									<Button
										type="submit"
										size="xs"
										variant="outline"
										className="cursor-pointer disabled:cursor-not-allowed"
										disabled={cliActionsDisabled || draftPath.trim() === binaryPath}
										data-testid="antigravity-binary-save"
									>
										Save path
									</Button>
									{(binaryPath || draftPath) && (
										<Button
											type="button"
											size="xs"
											variant="ghost"
											className="cursor-pointer disabled:cursor-not-allowed"
											disabled={cliActionsDisabled}
											onClick={() => {
												const previousDraft = draftPath;
												setDraftPath("");
												if (binaryPath) {
													void saveSettings(true, "").then((ok) => {
														if (ok) void refresh(false, false);
														else if (mountedRef.current) setDraftPath(previousDraft);
													});
												}
											}}
											data-testid="antigravity-binary-clear"
										>
											Clear
										</Button>
									)}
								</form>
							</section>
							<section className="space-y-2">
								<h3 className="text-xs uppercase tracking-widest text-muted-foreground">Session compaction</h3>
								<AntigravityCompactionModelRow
									value={compactionModel}
									allowBackgroundUse={allowBackgroundUse}
									disabled={!loaded || saving}
									onChange={(next) =>
										void saveSettings(
											enabled,
											binaryPath,
											autoUpdate,
											disableTelemetry,
											allowBackgroundUse,
											ackContextPreloading,
											allowPluginInference,
											autoRetryEmptyResponses,
											next,
										)
									}
								/>
							</section>
							<section className="space-y-2">
								<h3 className="text-xs uppercase tracking-widest text-muted-foreground">Model usage</h3>
								<p data-testid="antigravity-usage-notice" className="text-xs text-warning">
									These options are off by default. They may conflict with{" "}
									<a href="https://antigravity.google/terms/" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">Section 6(b) of Google’s Antigravity Terms</a>, whose wording leaves room for interpretation. Google’s interpretation and enforcement may change at any time. Violations may lead to suspension of your Antigravity access, without affecting your broader Google account.
								</p>
								<SettingsRow label="ACK context preloading" hint={"Use more of the model’s context window by splitting prompts over 190 KB across hidden ACK turns. With this off, older context stays in the local read-only MCP store. Moderate risk."}>
									<Toggle
										label="ACK context preloading"
										checked={ackContextPreloading}
										disabled={!loaded || saving}
										onChange={(next) => void saveSettings(enabled, binaryPath, autoUpdate, disableTelemetry, allowBackgroundUse, next)}
									/>
								</SettingsRow>
								<SettingsRow
									label="Auto-retry empty responses"
									hint={"Send one hidden follow-up prompt when the model stops after thinking with no reply or tool call. With this off, LearnHarness fails the turn so you can click Retry. Moderate risk."}
								>
									<Toggle
										label="Auto-retry empty responses"
										checked={autoRetryEmptyResponses}
										disabled={!loaded || saving}
										onChange={(next) =>
											void saveSettings(
												enabled,
												binaryPath,
												autoUpdate,
												disableTelemetry,
												allowBackgroundUse,
												ackContextPreloading,
												allowPluginInference,
												next,
											)
										}
									/>
								</SettingsRow>
								<SettingsRow label="Allow background use" hint={"Let Antigravity models run background jobs, graph extraction and compaction, and continue a lesson with finished results without waiting for your click. Moderate to high risk."}>
									<Toggle
										label="Allow background use"
										checked={allowBackgroundUse}
										disabled={!loaded || saving}
										onChange={(next) => void saveSettings(enabled, binaryPath, autoUpdate, disableTelemetry, next)}
									/>
								</SettingsRow>
								<SettingsRow label="Allow plugin inference" hint={"Let LearnHarness plugins call Antigravity directly. Plugins choose their own model; Flashcards follows the cheap slot unless you pick a model in its settings. Background plugin calls also require Allow background use. Moderate risk depending on plugin implementation."}>
									<Toggle
										label="Allow plugin inference"
										checked={allowPluginInference}
										disabled={!loaded || saving}
										onChange={(next) =>
											void saveSettings(
												enabled,
												binaryPath,
												autoUpdate,
												disableTelemetry,
												allowBackgroundUse,
												ackContextPreloading,
												next,
											)
										}
									/>
								</SettingsRow>
							</section>
						</div>
					</details>
				</>
			)}
			{enabled && showSignIn && !authInFlight && signInTermsOpen && (
				<ConnectionDialog
					label="Antigravity sign-in terms"
					testid="antigravity-sign-in-dialog"
					backdropTestid="antigravity-sign-in-dialog-backdrop"
					busy={false}
					onClose={() => {
						setSignInTermsOpen(false);
						return "closed";
					}}
				>
					<h2 className="text-sm font-semibold text-foreground">Sign in with Google</h2>
					<AntigravityTermsNotice
						testId="antigravity-sign-in-terms-notice"
						className="mt-3 text-xs leading-relaxed text-muted-foreground"
					/>
					<ConnectionFooter testid="antigravity-sign-in-dialog-footer">
						<Button
							type="button"
							variant="ghost"
							size="sm"
							className="cursor-pointer"
							onClick={() => setSignInTermsOpen(false)}
							data-testid="antigravity-sign-in-cancel"
						>
							Cancel
						</Button>
						<Button
							type="button"
							variant="default"
							size="sm"
							className="cursor-pointer disabled:cursor-not-allowed"
							disabled={authMutating || busy}
							onClick={() => {
								setSignInTermsOpen(false);
								void sendAuthAction({ action: "start" }, "Could not start Google sign-in.");
							}}
							data-testid="antigravity-sign-in-continue"
						>
							Continue
						</Button>
					</ConnectionFooter>
				</ConnectionDialog>
			)}
			{enabled && riskInfoOpen && (
				<ConnectionDialog
					label="Why Antigravity risk is not zero"
					testid="antigravity-risk-dialog"
					backdropTestid="antigravity-risk-dialog-backdrop"
					busy={false}
					wide={riskDetailsOpen}
					onClose={() => {
						setRiskInfoOpen(false);
						setRiskDetailsOpen(false);
						return "closed";
					}}
				>
					<h2 className="text-sm font-semibold text-foreground">
						{riskDetailsOpen ? "Antigravity ToS & enforcement risk assessment" : "Why isn’t the risk zero?"}
					</h2>
					{riskDetailsOpen ? (
						<AntigravityRiskDetails />
					) : (
						<div className="mt-3 space-y-2.5 text-xs leading-relaxed text-muted-foreground">
							<p>
								Antigravity support in LearnHarness is currently in beta—proceed with caution. Even with all optional switches
								turned off, LearnHarness runs an external agent loop (Pi)
								driving Google’s unmodified agy CLI over ACP and MCP (parking
								MCP tool calls and declining native Antigravity tools). Under Section 6(b) of Google’s{" "}
								<a
									href="https://antigravity.google/terms/"
									target="_blank"
									rel="noopener noreferrer"
									className="underline underline-offset-2 hover:text-foreground"
								>
									Antigravity Additional Terms of Service
								</a>
								, this boundary leaves room for interpretation, automated enforcement can flag accounts, and Google’s rules
								or classifier behavior can change at any time.
							</p>
							<p>
								The risk levels shown here (Low, Moderate, Moderate to high) are LearnHarness’s own estimates, not official
								ratings from Google:
							</p>
							<ul className="list-disc space-y-1 pl-4">
								<li>
									<strong className="font-medium text-foreground">Low (default):</strong> Interactive chat and side questions
									over agy acp with declared LearnHarness MCP tools only,
									native session/fork checkpoints, single-prompt cold-start
									replays with the local read-only MCP context store, a 15-minute quota cache, and no hidden retries or
									background probes.
								</li>
								<li>
									<strong className="font-medium text-foreground">Moderate:</strong> Enabling{" "}
									ACK context preloading,{" "}
									Auto-retry empty responses, or{" "}
									Allow plugin inference under Advanced settings.
								</li>
								<li>
									<strong className="font-medium text-foreground">Moderate to high:</strong> Enabling{" "}
									Allow background use (automatic compaction,
									follow-up wakes, background jobs, or graph extraction without a direct user turn).
								</li>
							</ul>
							<p>
								If Google flags an Antigravity Terms violation, enforcement is currently scoped to Antigravity access without
								suspending the rest of your Google account, and Google offers an appeal process—however, under Google’s{" "}
								single-appeal policy, a second flag after reinstatement
								can result in <strong className="font-medium text-foreground">permanent Antigravity suspension with no further appeal</strong>, and support cannot disclose automated
								triggers. For zero Antigravity ToS risk, use a standard{" "}
								<strong className="font-medium text-foreground">Gemini API key</strong> instead.
							</p>
						</div>
					)}
					<ConnectionFooter
						testid="antigravity-risk-dialog-footer"
						leading={
							<Button
								type="button"
								variant="outline"
								size="sm"
								className="cursor-pointer text-muted-foreground hover:text-foreground"
								onClick={() => setRiskDetailsOpen((open) => !open)}
								data-testid="antigravity-risk-details-toggle"
							>
								{riskDetailsOpen ? "← Back to summary" : "Full technical assessment"}
							</Button>
						}
					>
						<Button
							type="button"
							variant="default"
							size="sm"
							className="cursor-pointer"
							onClick={() => {
								setRiskInfoOpen(false);
								setRiskDetailsOpen(false);
							}}
							data-testid="antigravity-risk-dialog-close"
						>
							Close
						</Button>
					</ConnectionFooter>
				</ConnectionDialog>
			)}
		</div>
	);
}

/** The summarizer for Antigravity session compaction: an explicit model or the cheap slot. */
function AntigravityCompactionModelRow({ value, allowBackgroundUse, disabled, onChange }: {
	value: AntigravitySettings["compactionModel"];
	allowBackgroundUse: boolean;
	disabled: boolean;
	/** null follows the cheap slot. */
	onChange: (next: AntigravitySettings["compactionModel"] | null) => void;
}) {
	const { catalog } = useModelCatalog();
	const [open, setOpen] = useState(false);
	const cheap = catalog?.slots?.cheap?.model;
	const effective = value ?? cheap;
	const label = value ? prettyModel(value.id) : cheap ? `Cheap slot (${prettyModel(cheap.id)})` : "Cheap slot";
	return (
		<SettingsRow
			label="Compaction model"
			hint={
				<>
					Summarizes long Antigravity sessions. Follows the cheap slot unless you choose a model.
					{!effective && <span data-testid="antigravity-compaction-off" className="block text-warning">No model is set, so compaction stays off.</span>}
					<AntigravityBackgroundOffNote provider={effective?.provider} allowed={allowBackgroundUse} />
				</>
			}
		>
			<span className="relative">
				<SettingsMenuTrigger
					value={label}
					aria-label="Compaction model"
					data-testid="antigravity-compaction-model"
					aria-expanded={open}
					disabled={disabled}
					className="min-w-40"
					onClick={() => setOpen(!open)}
				/>
				{open && (
					<MenuShell
						preferredSide="down"
						anchorTestid="antigravity-compaction-model"
						testid="antigravity-compaction-model-menu"
						onClose={() => { setOpen(false); return "closed"; }}
						menuClass="flex w-[22rem] flex-col rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
					>
						<button
							type="button"
							data-testid="antigravity-compaction-follow-cheap"
							className="rounded-md px-2 py-1.5 text-left hover:bg-muted"
							onClick={() => { setOpen(false); onChange(null); }}
						>
							Follow cheap slot{cheap ? ` (${prettyModel(cheap.id)})` : ""}
						</button>
						<ModelMenuList
							models={antigravityBackgroundModels(catalog?.models, allowBackgroundUse)}
							effectiveId={value?.id}
							effectiveProvider={value?.provider}
							onPick={(entry) => { setOpen(false); onChange({ provider: entry.provider, id: entry.id }); }}
						/>
					</MenuShell>
				)}
			</span>
		</SettingsRow>
	);
}

/** Whether Antigravity may run helper agents (enabled and background use on).
 *  Undefined until the settings read lands; a caller that already holds the
 *  settings record passes it and skips the mount read. */
export function useAntigravityBackgroundAllowed(known?: AntigravitySettings | null): boolean | undefined {
	const initial = known === undefined ? undefined : known?.enabled === true && known.allowBackgroundUse === true;
	const [allowed, setAllowed] = useState<boolean | undefined>(initial);
	const load = useCallback(async (signal?: AbortSignal) => {
		try {
			const response = await fetch("/api/settings", { cache: "no-store", signal });
			if (!response.ok) return;
			const body = (await response.json()) as { settings: UserSettings | null };
			if (!signal?.aborted) setAllowed(body.settings?.antigravity?.enabled === true && body.settings.antigravity.allowBackgroundUse === true);
		} catch {
			// Best-effort read
		}
	}, []);
	const knownByCaller = known !== undefined;
	useEffect(() => {
		if (knownByCaller) return;
		const controller = new AbortController();
		void load(controller.signal);
		return () => controller.abort();
	}, [load, knownByCaller]);
	useEffect(() => {
		if (initial !== undefined) setAllowed(initial);
	}, [initial]);
	useSettingsSaved((section) => {
		if (section === "antigravity") void load();
	});
	return allowed;
}

/** Background-tier pickers (cheap, vision, compaction) list Antigravity only while background use is on. */
export function antigravityBackgroundModels<T extends { provider: string }>(models: T[] | undefined, allowed: boolean | undefined): T[] | undefined {
	return allowed ? models : models?.filter((model) => model.provider !== ANTIGRAVITY_PROVIDER);
}

/** Explains an empty Cheap or Vision picker that only Antigravity could fill. */
export function AntigravityEmptySlotNote({ slot, models, allowed }: {
	slot: "cheap" | "vision";
	models: readonly { provider: string; input: readonly string[] }[] | undefined;
	allowed: boolean | undefined;
}) {
	if (allowed !== false || !models?.some((model) => model.provider === ANTIGRAVITY_PROVIDER)) return null;
	const selectable = models.filter((model) => model.provider !== ANTIGRAVITY_PROVIDER &&
		(slot === "cheap" || model.input.includes("image") || model.provider === CUSTOM_PROVIDER.id));
	if (selectable.length > 0) return null;
	return (
		<span data-testid={`antigravity-empty-slot-${slot}`} className="block text-xs text-warning">
			No other connected model can fill this slot. Antigravity fills it only with Allow background use
			(Settings → Providers → Antigravity → Advanced settings). Until then,{" "}
			{slot === "cheap"
				? "research, demos, grading, graph extraction, and automatic session compaction stay off."
				: "visuals and the PDF reader stay off."}
		</span>
	);
}

/** Marks a saved Antigravity pick that cannot run while background use is off. */
export function AntigravityBackgroundOffNote({ provider, allowed }: { provider: string | undefined; allowed: boolean | undefined }) {
	if (provider !== ANTIGRAVITY_PROVIDER || allowed !== false) return null;
	return (
		<span data-testid="antigravity-background-off" className="block text-xs text-warning">
			Background use is off for Antigravity. Choose another model.
		</span>
	);
}
