"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
	ANTIGRAVITY_CLI_MINIMUM_VERSION,
	type AntigravityCliAuthStatus,
	type AntigravityCliStatus,
	type UserSettings,
} from "@/src/core";
import { notifySettingsSaved, useSettingsSaved } from "@/components/settings-signal";
import { Button } from "@/components/ui/button";
import { Toggle } from "./controls";

export function antigravityCliStatusLabel(status: AntigravityCliStatus | null): string {
	switch (status?.state) {
		case "not-found": return "Not found";
		case "meets-minimum": return `Version ${status.version} · meets minimum`;
		case "update-required": return `Version ${status.version} · update required`;
		default: return "Version could not be checked";
	}
}

function validAuthStatus(value: unknown): value is AntigravityCliAuthStatus {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const v = value as Record<string, unknown>;
	return typeof v.loggedIn === "boolean" && typeof v.authMethod === "string";
}

function authDetailLabel(auth: AntigravityCliAuthStatus, modelCount: number | undefined): string {
	const parts: string[] = [];
	if (auth.authMethod === "google-oauth") parts.push("Google OAuth (agy)");
	else if (auth.authMethod === "api-key") parts.push("API key");
	if (auth.quotaSummary) parts.push(auth.quotaSummary);
	if (typeof modelCount === "number" && modelCount > 0) {
		parts.push(`${modelCount} models`);
	}
	return parts.length > 0 ? parts.join(" · ") : "Using local agy sign-in";
}

export function AntigravityCliInstallationStatus() {
	const [enabled, setEnabled] = useState(false);
	const [loaded, setLoaded] = useState(false);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [status, setStatus] = useState<AntigravityCliStatus | null>(null);
	const [busy, setBusy] = useState(false);
	const [authBusy, setAuthBusy] = useState(false);
	const [authMessage, setAuthMessage] = useState<string | null>(null);
	const request = useRef<AbortController | null>(null);
	const settingsRead = useRef<AbortController | null>(null);
	const settingsWrite = useRef<AbortController | null>(null);

	const read = useCallback(async () => {
		settingsRead.current?.abort();
		const controller = new AbortController();
		settingsRead.current = controller;
		setLoaded(false);
		try {
			const response = await fetch("/api/settings", { cache: "no-store", signal: controller.signal });
			if (!response.ok) throw new Error("settings unavailable");
			const body = await response.json() as { settings: UserSettings | null };
			if (!controller.signal.aborted) {
				setEnabled(body.settings?.antigravityCli?.enabled === true);
				setLoaded(true);
				setError(null);
			}
		} catch {
			if (!controller.signal.aborted) setError("Could not load Antigravity CLI settings.");
		}
	}, []);

	useEffect(() => {
		void read();
		return () => {
			settingsRead.current?.abort();
			settingsWrite.current?.abort();
		};
	}, [read]);

	useSettingsSaved((section) => {
		if (section === "antigravityCli") void read();
	});

	const save = async (next: boolean) => {
		const controller = new AbortController();
		settingsWrite.current = controller;
		settingsRead.current?.abort();
		setSaving(true);
		setError(null);
		try {
			const response = await fetch("/api/antigravity-cli", {
				method: "PUT",
				headers: { "Content-Type": "application/json", "x-learnharness-antigravity-cli": "1" },
				body: JSON.stringify({ enabled: next }),
				signal: controller.signal,
			});
			if (!response.ok) throw new Error("settings write failed");
			const body = await response.json() as { settings: UserSettings };
			if (typeof body.settings?.antigravityCli?.enabled !== "boolean") throw new Error("invalid settings response");
			if (!controller.signal.aborted) {
				setEnabled(body.settings.antigravityCli.enabled);
				notifySettingsSaved("antigravityCli");
			}
		} catch {
			if (!controller.signal.aborted) setError("Could not save Antigravity CLI settings.");
		} finally {
			if (!controller.signal.aborted) setSaving(false);
		}
	};

	const refresh = useCallback(async () => {
		if (!enabled) return;
		request.current?.abort();
		const controller = new AbortController();
		request.current = controller;
		setBusy(true);
		try {
			const response = await fetch("/api/antigravity-cli", {
				cache: "no-store",
				signal: controller.signal,
				headers: { "x-learnharness-antigravity-cli": "1" },
			});
			if (!response.ok) throw new Error("status unavailable");
			const value = await response.json() as AntigravityCliStatus;
			if (
				!["not-found", "meets-minimum", "update-required", "version-unchecked"].includes(value.state)
				|| value.minimumVersion !== ANTIGRAVITY_CLI_MINIMUM_VERSION
				|| (value.version !== null && (typeof value.version !== "string" || !/^\d+\.\d+\.\d+$/.test(value.version)))
				|| (value.auth !== undefined && !validAuthStatus(value.auth))
			) {
				throw new Error("invalid status");
			}
			if (!controller.signal.aborted) setStatus(value);
		} catch {
			if (!controller.signal.aborted) setStatus(null);
		} finally {
			if (!controller.signal.aborted) setBusy(false);
		}
	}, [enabled]);

	useEffect(() => {
		if (enabled) void refresh();
		else {
			request.current?.abort();
			setStatus(null);
			setBusy(false);
			setAuthBusy(false);
			setAuthMessage(null);
		}
		return () => request.current?.abort();
	}, [enabled, refresh]);

	const runAuth = async (action: "login" | "logout", force = false) => {
		setAuthBusy(true);
		setAuthMessage(null);
		try {
			const response = await fetch("/api/antigravity-cli/auth", {
				method: "POST",
				headers: { "Content-Type": "application/json", "x-learnharness-antigravity-cli": "1" },
				body: JSON.stringify(action === "login" && force ? { action, force: true } : { action }),
			});
			const body = await response.json().catch(() => ({})) as {
				ok?: boolean;
				alreadyLoggedIn?: boolean;
				launched?: boolean;
				error?: string;
			};
			if (body.ok) {
				if (action === "logout") {
					setAuthMessage("Signed out of Antigravity CLI.");
				} else if (body.alreadyLoggedIn) {
					setAuthMessage("Connected using existing local agy login.");
				} else {
					setAuthMessage("Opened Antigravity CLI Google login terminal. Finish sign-in, then click Check again.");
				}
				await refresh();
				notifySettingsSaved("antigravityCli");
			} else {
				setAuthMessage(body.error ?? "Antigravity CLI authentication failed.");
			}
		} catch {
			setAuthMessage("Antigravity CLI authentication request failed.");
		} finally {
			setAuthBusy(false);
		}
	};

	const auth = status?.state === "meets-minimum" ? status.auth : undefined;

	return <div className="space-y-2" data-testid="antigravity-cli-installation">
		<div className="flex items-center gap-3">
			<span className="font-prose text-(length:--lh-prose-size) text-foreground">Antigravity CLI (agy)</span>
			<Toggle
				label="Antigravity CLI (agy)"
				checked={enabled}
				disabled={!loaded || saving}
				onChange={(next) => void save(next)}
			/>
		</div>
		{error && <p role="alert" className="text-xs text-error">{error}</p>}
		{enabled && <>
			<div className="flex flex-wrap items-center gap-3">
				<span role="status" className="text-xs text-muted-foreground">{busy ? "Checking…" : antigravityCliStatusLabel(status)}</span>
				<Button
					type="button"
					size="xs"
					variant="outline"
					className="cursor-pointer disabled:cursor-not-allowed"
					disabled={busy}
					onClick={() => void refresh()}
					data-testid="antigravity-cli-check-again"
				>
					Check again
				</Button>
			</div>
			{auth && <div className="flex flex-wrap items-center gap-2 text-xs" data-testid="antigravity-cli-auth-row">
				<span className={auth.loggedIn ? "text-success font-medium" : "text-muted-foreground"}>
					{auth.loggedIn ? "Signed in" : "Not signed in"}
				</span>
				{auth.loggedIn && <span className="text-muted-foreground">· {authDetailLabel(auth, status?.modelCount)}</span>}
				{!auth.loggedIn && (
					<Button
						type="button"
						size="xs"
						variant="outline"
						className="cursor-pointer"
						disabled={busy || authBusy}
						onClick={() => void runAuth("login")}
						data-testid="antigravity-cli-sign-in"
					>
						Sign in via agy
					</Button>
				)}
				{auth.loggedIn && <>
					<Button
						type="button"
						size="xs"
						variant="outline"
						className="cursor-pointer"
						disabled={busy || authBusy}
						onClick={() => void runAuth("login", true)}
						data-testid="antigravity-cli-reauth"
					>
						Switch account
					</Button>
					<Button
						type="button"
						size="xs"
						variant="ghost"
						className="cursor-pointer text-muted-foreground hover:text-error"
						disabled={busy || authBusy}
						onClick={() => void runAuth("logout")}
						data-testid="antigravity-cli-sign-out"
					>
						Sign out
					</Button>
				</>}
			</div>}
			{authMessage && <p className="text-xs text-muted-foreground" data-testid="antigravity-cli-auth-message">{authMessage}</p>}
			<p className="text-xs leading-relaxed text-muted-foreground">
				<strong className="font-medium">
					Connect your local Google Antigravity CLI (`agy`) via official ACP + MCP tools, reusing your existing `agy` Google sign-in.
				</strong>{" "}
				LearnHarness starts `agy acp` automatically when a turn runs.
			</p>
			<p className="text-xs leading-relaxed text-muted-foreground">
				Requires Antigravity CLI v{ANTIGRAVITY_CLI_MINIMUM_VERSION}+.{" "}
				<a href="https://antigravity.google/docs/cli/acp" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
					ACP Docs ↗
				</a>
			</p>
		</>}
	</div>;
}
