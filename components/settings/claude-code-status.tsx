"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { CLAUDE_CODE_MINIMUM_VERSION, type ClaudeCodeAuthOperation, type ClaudeCodeAuthStatus, type ClaudeCodeStatus, type UserSettings } from "@/src/core";
import { notifySettingsSaved, useSettingsSaved } from "@/components/settings-signal";
import { Button } from "@/components/ui/button";
import { Toggle } from "./controls";

export function claudeCodeStatusLabel(status: ClaudeCodeStatus | null): string {
	switch (status?.state) {
		case "not-found": return "Not found";
		case "meets-minimum": return `Version ${status.version} · meets minimum`;
		case "update-required": return `Version ${status.version} · update required`;
		default: return "Version could not be checked";
	}
}

export function claudeCodeAuthLabel(auth: ClaudeCodeAuthStatus | null): string {
	if (auth?.state === "signed-out") return "Not signed in";
	if (auth?.state !== "signed-in") return "Sign-in status could not be checked";
	const parts = ["Signed in"];
	if (auth.method === "subscription") parts.push(auth.plan ? `Claude ${auth.plan}` : "Claude subscription");
	if (auth.email) parts.push(auth.email);
	return parts.join(" · ");
}

/** Signed in, but not through a Claude plan login: say who bills it. Models keep working. */
export function claudeCodeBillingWarning(auth: ClaudeCodeAuthStatus | null): string | null {
	if (auth?.state !== "signed-in") return null;
	switch (auth.method) {
		case "subscription": return null;
		case "api-key": return "Claude Code is using an API key: usage is billed per token, not to your Claude subscription.";
		case "third-party": return "Claude Code is using a cloud provider such as Amazon Bedrock: usage is billed by that provider, not to your Claude subscription.";
		case "token": return "Claude Code is using an access token from its environment. LearnHarness can't tell whether it bills your Claude subscription.";
		default: return "Claude Code is signed in another way. LearnHarness can't tell whether it bills your Claude subscription.";
	}
}

const AUTH_URL = "/api/claude-code/auth";
const AUTH_HEADERS = { "x-learnharness-claude-code": "1" };

function isAuthStatus(value: unknown): value is ClaudeCodeAuthStatus {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const v = value as Record<string, unknown>;
	return ["signed-in", "signed-out", "unavailable"].includes(v.state as string)
		&& (v.method === null || ["subscription", "api-key", "token", "third-party", "other"].includes(v.method as string))
		&& (v.plan === null || typeof v.plan === "string")
		&& (v.email === null || typeof v.email === "string")
		&& ["idle", "pending", "failed"].includes(v.login as string)
		&& typeof v.controls === "boolean";
}

function serverMessage(body: unknown, fallback: string): string {
	const message = body && typeof body === "object" ? (body as { error?: unknown }).error : undefined;
	return typeof message === "string" && message.length > 0 && message.length <= 300 ? message : fallback;
}

/** Sign-in runs in Claude Code's own browser flow; LearnHarness only starts, cancels,
 * and reads it. `check` changes whenever the user asks to check again. */
function ClaudeCodeSignIn({ check }: { check: number }) {
	const [auth, setAuth] = useState<ClaudeCodeAuthStatus | null>(null);
	const [reading, setReading] = useState(true);
	const [action, setAction] = useState<ClaudeCodeAuthOperation | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [confirmSignOut, setConfirmSignOut] = useState(false);
	const read = useRef<AbortController | null>(null);
	const write = useRef<AbortController | null>(null);

	const readAuth = useCallback(async () => {
		read.current?.abort();
		const controller = new AbortController();
		read.current = controller;
		setReading(true);
		try {
			const response = await fetch(AUTH_URL, { cache: "no-store", signal: controller.signal, headers: AUTH_HEADERS });
			const body: unknown = await response.json();
			if (!response.ok || !isAuthStatus(body)) throw new Error("status unavailable");
			if (!controller.signal.aborted) setAuth(body);
		} catch {
			if (!controller.signal.aborted) setAuth(null);
		} finally {
			if (!controller.signal.aborted) setReading(false);
		}
	}, []);
	useEffect(() => {
		void readAuth();
	}, [check, readAuth]);
	useEffect(() => () => { read.current?.abort(); write.current?.abort(); }, []);

	// While the CLI waits for the browser, poll only the login progress (no CLI process),
	// then read the full status once it ends.
	useEffect(() => {
		if (auth?.login !== "pending") return;
		let stopped = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const tick = async () => {
			try {
				const response = await fetch(`${AUTH_URL}?progress=1`, { cache: "no-store", headers: AUTH_HEADERS });
				const body = await response.json() as { login?: unknown };
				if (stopped) return;
				if (!response.ok || body.login !== "pending") { void readAuth(); return; }
			} catch {
				if (stopped) return;
			}
			timer = setTimeout(() => void tick(), 2000);
		};
		timer = setTimeout(() => void tick(), 2000);
		return () => { stopped = true; clearTimeout(timer); };
	}, [auth, readAuth]);

	const control = async (op: ClaudeCodeAuthOperation) => {
		write.current?.abort();
		const controller = new AbortController();
		write.current = controller;
		read.current?.abort();
		setAction(op);
		setError(null);
		try {
			const response = await fetch(AUTH_URL, { method: "POST", cache: "no-store", signal: controller.signal,
				headers: { ...AUTH_HEADERS, "Content-Type": "application/json" }, body: JSON.stringify({ op }) });
			const body: unknown = await response.json();
			if (!response.ok) throw new Error(serverMessage(body, "Claude Code's sign-in could not be changed."));
			if (!isAuthStatus(body)) throw new Error("Claude Code's sign-in could not be changed.");
			if (!controller.signal.aborted) { setAuth(body); setReading(false); setConfirmSignOut(false); }
		} catch (cause) {
			if (!controller.signal.aborted) {
				setError(cause instanceof Error && cause.message !== "Failed to fetch" ? cause.message : "Claude Code's sign-in could not be changed.");
				void readAuth();
			}
		} finally {
			if (!controller.signal.aborted) setAction(null);
		}
	};

	const pending = auth?.login === "pending";
	const signedIn = auth?.state === "signed-in";
	const subscription = signedIn && auth.method === "subscription";
	const warning = claudeCodeBillingWarning(auth);
	const busy = action !== null;
	const label = reading && !auth ? "Checking sign-in…" : pending ? "Waiting for sign-in in your browser…" : claudeCodeAuthLabel(auth);

	return <div className="space-y-2" data-testid="claude-code-sign-in">
		<div className="flex flex-wrap items-center gap-3">
			<span role="status" className="text-xs text-muted-foreground">{label}</span>
			{auth?.controls && !confirmSignOut && <>
				{pending && <Button type="button" size="xs" variant="outline" className="cursor-pointer disabled:cursor-not-allowed" disabled={busy} onClick={() => void control("cancel")} data-testid="claude-code-sign-in-cancel">Cancel</Button>}
				{!pending && auth.state !== "unavailable" && !subscription && <Button type="button" size="xs" variant="outline" className="cursor-pointer disabled:cursor-not-allowed" disabled={busy || reading} onClick={() => void control("login")} data-testid="claude-code-sign-in-start">{action === "login" ? "Opening browser…" : "Sign in with Claude"}</Button>}
				{!pending && signedIn && <Button type="button" size="xs" variant="ghost" className="cursor-pointer text-error hover:bg-error/10 hover:text-error disabled:cursor-not-allowed" disabled={busy || reading} onClick={() => { setError(null); setConfirmSignOut(true); }} data-testid="claude-code-sign-out">Sign out</Button>}
			</>}
		</div>
		{confirmSignOut && <div className="space-y-2" data-testid="claude-code-sign-out-confirmation">
			<p className="text-xs leading-relaxed text-foreground">Sign Claude Code out on this computer? This also signs out Claude Code in your terminal.</p>
			<div className="flex flex-wrap items-center gap-2">
				<Button type="button" size="xs" variant="destructive" className="cursor-pointer disabled:cursor-not-allowed" disabled={busy} onClick={() => void control("logout")} data-testid="claude-code-confirm-sign-out">{action === "logout" ? "Signing out…" : "Sign out of Claude Code"}</Button>
				<Button type="button" size="xs" variant="outline" className="cursor-pointer disabled:cursor-not-allowed" disabled={busy} onClick={() => setConfirmSignOut(false)}>Cancel</Button>
			</div>
		</div>}
		{pending && auth?.controls && <p className="text-xs leading-relaxed text-muted-foreground">Finish signing in in the browser window that opened. If no browser opened, cancel and run <code>claude auth login</code> in a terminal.</p>}
		{auth?.login === "failed" && !subscription && !pending && <p role="alert" className="text-xs text-error">Sign-in didn&apos;t finish. Run <code>claude auth login</code> in a terminal, then click Check again.</p>}
		{error && <p role="alert" className="text-xs text-error">{error}</p>}
		{warning && <p role="alert" className="text-xs leading-relaxed text-warning">{warning}</p>}
		{auth?.state === "unavailable" && <p className="text-xs leading-relaxed text-muted-foreground">Run <code>claude auth status</code> in a terminal to see how Claude Code is signed in.</p>}
		{auth && !auth.controls && auth.state !== "unavailable" && <p className="text-xs leading-relaxed text-muted-foreground">To sign in or out, run <code>claude auth login</code> or <code>claude auth logout</code> in a terminal on the machine running LearnHarness.</p>}
	</div>;
}

export function ClaudeCodeInstallationStatus() {
	const [enabled, setEnabled] = useState(false);
	const [loaded, setLoaded] = useState(false);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [status, setStatus] = useState<ClaudeCodeStatus | null>(null);
	const [busy, setBusy] = useState(false);
	const [checks, setChecks] = useState(0);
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
				setEnabled(body.settings?.claudeCode?.enabled === true);
				setLoaded(true);
				setError(null);
			}
		} catch {
			if (!controller.signal.aborted) setError("Could not load Claude Code settings.");
		}
	}, []);
	useEffect(() => {
		void read();
		return () => { settingsRead.current?.abort(); settingsWrite.current?.abort(); };
	}, [read]);
	useSettingsSaved((section) => { if (section === "claudeCode") void read(); });

	const save = async (next: boolean) => {
		const controller = new AbortController();
		settingsWrite.current = controller;
		settingsRead.current?.abort();
		setSaving(true);
		setError(null);
		try {
			const response = await fetch("/api/settings/claudeCode", { method: "PUT", headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ enabled: next }), signal: controller.signal });
			if (!response.ok) throw new Error("settings write failed");
			const body = await response.json() as { settings: UserSettings };
			if (typeof body.settings?.claudeCode?.enabled !== "boolean") throw new Error("invalid settings response");
			if (!controller.signal.aborted) {
				setEnabled(body.settings.claudeCode.enabled);
				notifySettingsSaved("claudeCode");
			}
		} catch {
			if (!controller.signal.aborted) setError("Could not save Claude Code settings.");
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
			const response = await fetch("/api/claude-code", { cache: "no-store", signal: controller.signal, headers: { "x-learnharness-claude-code": "1" } });
			if (!response.ok) throw new Error("status unavailable");
			const value = await response.json() as ClaudeCodeStatus;
			if (!["not-found", "meets-minimum", "update-required", "version-unchecked"].includes(value.state)
				|| value.minimumVersion !== CLAUDE_CODE_MINIMUM_VERSION
				|| (value.version !== null && (typeof value.version !== "string" || !/^\d+\.\d+\.\d+$/.test(value.version)))) throw new Error("invalid status");
			if (!controller.signal.aborted) setStatus(value);
		} catch {
			if (!controller.signal.aborted) setStatus(null);
		} finally {
			if (!controller.signal.aborted) setBusy(false);
		}
	}, [enabled]);
	useEffect(() => {
		if (enabled) void refresh();
		else { request.current?.abort(); setStatus(null); setBusy(false); }
		return () => request.current?.abort();
	}, [enabled, refresh]);

	return <div className="space-y-2" data-testid="claude-code-installation">
		<div className="flex items-center gap-3">
			<span className="font-prose text-(length:--lh-prose-size) text-foreground">Claude Code</span>
			<Toggle label="Claude Code" checked={enabled} disabled={!loaded || saving} onChange={(next) => void save(next)} />
		</div>
		{error && <p role="alert" className="text-xs text-error">{error}</p>}
		{enabled && <>
			<div className="flex flex-wrap items-center gap-3">
				<span role="status" className="text-xs text-muted-foreground">{busy ? "Checking…" : claudeCodeStatusLabel(status)}</span>
				<Button type="button" size="xs" variant="outline" className="cursor-pointer disabled:cursor-not-allowed" disabled={busy} onClick={() => { void refresh(); setChecks((count) => count + 1); }} data-testid="claude-code-check-again">Check again</Button>
			</div>
			{status?.state === "meets-minimum" && <ClaudeCodeSignIn check={checks} />}
			<p className="text-xs leading-relaxed text-muted-foreground"><strong className="font-medium">Install Claude Code, sign in with your Claude account, then select a Claude Code model here.</strong> LearnHarness starts it when needed—no background process required.</p>
			<p className="text-xs leading-relaxed text-muted-foreground">Checks installation and sign-in only—not model access or quota. Claude Code controls billing, and signs in through its own browser flow: LearnHarness never sees your Claude credentials. Requires v{CLAUDE_CODE_MINIMUM_VERSION}+. <a href="https://code.claude.com/docs/en/setup" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">Setup ↗</a></p>
			<p className="text-xs leading-relaxed text-muted-foreground">Verify AI claims independently—they may be inaccurate, incomplete, misleading, or outdated.</p>
		</>}
	</div>;
}
