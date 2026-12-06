"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ANTIGRAVITY_MINIMUM_VERSION, type AntigravitySignInState, type AntigravityStatus, type UserSettings } from "@/src/core";
import { notifySettingsSaved, useSettingsSaved } from "@/components/settings-signal";
import { Button } from "@/components/ui/button";
import { Toggle } from "./controls";

export function antigravityStatusLabel(status: AntigravityStatus | null): string {
	switch (status?.state) {
		case "not-found": return "Not found";
		case "meets-minimum": return `Version ${status.version} · meets minimum`;
		case "update-required": return `Version ${status.version} · update required`;
		default: return "Version could not be checked";
	}
}

const PHASES = new Set(["idle", "starting", "waiting-for-code", "finishing"]);
const HEADERS = { "x-learnharness-antigravity": "1" };

const BROWSER_ACTION = /^\/api\/antigravity\/browser\?id=[0-9a-f-]{36}$/;

/** Accept only the shape the server sends; the sign-in link is this app's own one-use action. */
function readSignIn(value: unknown): AntigravitySignInState | null {
	const v = value as Partial<AntigravitySignInState> | null;
	if (!v || typeof v !== "object" || !PHASES.has(v.phase as string) || typeof v.signedIn !== "boolean") return null;
	if (v.browserAction !== undefined && (typeof v.browserAction !== "string" || !BROWSER_ACTION.test(v.browserAction))) return null;
	if (v.error !== undefined && typeof v.error !== "string") return null;
	if (v.accountModelCount !== undefined && (!Number.isSafeInteger(v.accountModelCount) || v.accountModelCount < 0)) return null;
	return {
		phase: v.phase!, signedIn: v.signedIn,
		...(v.browserAction ? { browserAction: v.browserAction } : {}),
		...(v.error ? { error: v.error } : {}),
		...(v.accountModelCount ? { accountModelCount: v.accountModelCount } : {}),
	};
}


function readStatus(value: unknown): AntigravityStatus | null {
	const v = value as AntigravityStatus | null;
	if (!v || !["not-found", "meets-minimum", "update-required", "version-unchecked"].includes(v.state)
		|| v.minimumVersion !== ANTIGRAVITY_MINIMUM_VERSION
		|| (v.version !== null && (typeof v.version !== "string" || !/^\d+\.\d+\.\d+$/.test(v.version)))) return null;
	return { state: v.state, version: v.version, minimumVersion: v.minimumVersion };
}

export function AntigravityInstallationStatus({ pollMs = 1500 }: { pollMs?: number } = {}) {
	const [enabled, setEnabled] = useState(false);
	const [background, setBackground] = useState(true);
	const [loaded, setLoaded] = useState(false);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [status, setStatus] = useState<AntigravityStatus | null>(null);
	const [signIn, setSignIn] = useState<AntigravitySignInState | null>(null);
	const [busy, setBusy] = useState(false);
	const [acting, setActing] = useState(false);
	const codeRef = useRef<HTMLInputElement>(null);
	const request = useRef<AbortController | null>(null);
	const settingsRead = useRef<AbortController | null>(null);
	const settingsWrite = useRef<AbortController | null>(null);
	const wasSignedIn = useRef<boolean | null>(null);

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
				setEnabled(body.settings?.antigravity?.enabled === true);
				setBackground(body.settings?.antigravity?.allowBackgroundUse !== false);
				setLoaded(true);
				setError(null);
			}
		} catch {
			if (!controller.signal.aborted) setError("Could not load Antigravity settings.");
		}
	}, []);
	useEffect(() => {
		void read();
		return () => { settingsRead.current?.abort(); settingsWrite.current?.abort(); };
	}, [read]);
	useSettingsSaved((section) => { if (section === "antigravity") void read(); });

	// The section is replaced whole on save, so both fields always travel together.
	const save = async (next: { enabled: boolean; allowBackgroundUse: boolean }) => {
		const controller = new AbortController();
		settingsWrite.current = controller;
		settingsRead.current?.abort();
		setSaving(true);
		setError(null);
		try {
			const response = await fetch("/api/settings/antigravity", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(next),
				signal: controller.signal,
			});
			if (!response.ok) throw new Error("settings write failed");
			const body = await response.json() as { settings: UserSettings };
			if (typeof body.settings?.antigravity?.enabled !== "boolean") throw new Error("invalid settings response");
			if (!controller.signal.aborted) {
				setEnabled(body.settings.antigravity.enabled);
				setBackground(body.settings.antigravity.allowBackgroundUse !== false);
				notifySettingsSaved("antigravity");
			}
		} catch {
			if (!controller.signal.aborted) setError("Could not save Antigravity settings.");
		} finally {
			if (!controller.signal.aborted) setSaving(false);
		}
	};

	/** The model menus change when the learner signs in or out: tell the other settings views. */
	const adopt = useCallback((next: AntigravitySignInState | null) => {
		setSignIn(next);
		if (next && next.phase === "idle") {
			if (wasSignedIn.current !== null && wasSignedIn.current !== next.signedIn) notifySettingsSaved("antigravity");
			wasSignedIn.current = next.signedIn;
		}
	}, []);

	const refresh = useCallback(async () => {
		if (!enabled) return;
		request.current?.abort();
		const controller = new AbortController();
		request.current = controller;
		setBusy(true);
		try {
			const response = await fetch("/api/antigravity", { cache: "no-store", signal: controller.signal, headers: HEADERS });
			if (!response.ok) throw new Error("status unavailable");
			const value = await response.json() as unknown;
			const installation = readStatus(value);
			if (!installation) throw new Error("invalid status");
			if (!controller.signal.aborted) {
				setStatus(installation);
				adopt(readSignIn((value as { signIn?: unknown }).signIn));
			}
		} catch {
			if (!controller.signal.aborted) { setStatus(null); setSignIn(null); }
		} finally {
			if (!controller.signal.aborted) setBusy(false);
		}
	}, [enabled, adopt]);
	useEffect(() => {
		if (enabled) void refresh();
		else { request.current?.abort(); setStatus(null); setSignIn(null); setBusy(false); }
		return () => request.current?.abort();
	}, [enabled, refresh]);

	// Follow agy while a sign-in is under way; it can take a minute to start on Windows.
	// Only the sign-in state: the installation does not change mid-sign-in, and each full
	// read runs `agy --version`.
	const inFlight = signIn !== null && signIn.phase !== "idle";
	const follow = useCallback(async () => {
		try {
			const response = await fetch("/api/antigravity?only=sign-in", { cache: "no-store", headers: HEADERS });
			if (!response.ok) return;
			const next = readSignIn(((await response.json()) as { signIn?: unknown }).signIn);
			if (next) adopt(next);
		} catch { /* the next tick retries */ }
	}, [adopt]);
	useEffect(() => {
		if (!inFlight) return;
		const timer = setInterval(() => void follow(), pollMs);
		return () => clearInterval(timer);
	}, [inFlight, follow, pollMs]);

	const send = async (body: { op: "start" | "cancel" | "sign-out" } | { op: "submit"; code: string }) => {
		setActing(true);
		try {
			const response = await fetch("/api/antigravity", {
				method: "POST",
				cache: "no-store",
				headers: { ...HEADERS, "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			if (!response.ok) throw new Error("sign-in action failed");
			const next = readSignIn(await response.json());
			if (!next) throw new Error("invalid sign-in response");
			adopt(next);
		} catch {
			setSignIn((current) => ({ ...(current ?? { phase: "idle", signedIn: false }), error: "Could not reach Antigravity sign-in. Try again." }));
		} finally {
			setActing(false);
		}
	};
	const submitCode = () => {
		const code = codeRef.current?.value.trim() ?? "";
		if (code) void send({ op: "submit", code });
	};
	/** A browser tab follows the link; the desktop window has no tabs, so its main process opens the page. */
	const openSignInPage = (event: { preventDefault(): void }, action: string) => {
		const open = window.lh?.openAntigravitySignIn;
		if (!open) return;
		event.preventDefault();
		open(action).catch(() => setSignIn((current) => current && { ...current, error: "Could not open Google sign-in. Try the link again." }));
	};

	const installed = status?.state === "meets-minimum" || status?.state === "version-unchecked";

	return <div className="space-y-2 pt-3 border-t border-border/50" data-testid="antigravity-installation">
		<div className="flex items-center gap-3">
			<span className="font-prose text-(length:--lh-prose-size) text-foreground">Antigravity (ACP)</span>
			<Toggle label="Antigravity (ACP)" checked={enabled} disabled={!loaded || saving} onChange={(next) => void save({ enabled: next, allowBackgroundUse: background })} />
		</div>
		{error && <p role="alert" className="text-xs text-error">{error}</p>}
		{enabled && <>
			<div className="flex flex-wrap items-center gap-3">
				<span role="status" className="text-xs text-muted-foreground">{busy ? "Checking…" : antigravityStatusLabel(status)}</span>
				<Button type="button" size="xs" variant="outline" className="cursor-pointer disabled:cursor-not-allowed" disabled={busy} onClick={() => void refresh()} data-testid="antigravity-check-again">Check again</Button>
			</div>
			{signIn && <div className="space-y-2" data-testid="antigravity-sign-in-panel">
				{signIn.phase === "idle" && signIn.signedIn && <div className="flex flex-wrap items-center gap-3">
					<span className="text-xs text-foreground" data-testid="antigravity-signed-in">Signed in with Google on LearnHarness&apos;s own Antigravity profile.</span>
					<Button type="button" size="xs" variant="ghost" disabled={acting} onClick={() => void send({ op: "sign-out" })} data-testid="antigravity-sign-out">Sign out</Button>
				</div>}
				{signIn.phase === "idle" && signIn.signedIn && <p className="text-xs text-muted-foreground" data-testid="antigravity-models">
					{signIn.accountModelCount
						? `${signIn.accountModelCount} models from your Antigravity account.`
						: "Showing LearnHarness's built-in list of Antigravity models until Antigravity reports yours."}
				</p>}
				{signIn.phase === "idle" && !signIn.signedIn && <Button type="button" size="xs" variant="outline" disabled={acting || !installed} onClick={() => void send({ op: "start" })} data-testid="antigravity-sign-in">Sign in with Google</Button>}
				{signIn.phase === "starting" && <p role="status" className="text-xs text-muted-foreground">Starting Antigravity… This can take up to a minute on Windows.</p>}
				{signIn.phase === "waiting-for-code" && signIn.browserAction && <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); submitCode(); }}>
					<p className="text-xs leading-relaxed text-muted-foreground">
						1. <a href={signIn.browserAction} target="_blank" rel="noopener noreferrer" onClick={(event) => openSignInPage(event, signIn.browserAction!)} className="underline underline-offset-2 hover:text-foreground" data-testid="antigravity-sign-in-link">Open Google sign-in ↗</a> and sign in.
						{" "}2. Copy the code Google&apos;s Antigravity page shows and paste it here.
					</p>
					<div className="flex items-center gap-2">
						<input ref={codeRef} aria-label="Antigravity sign-in code" data-testid="antigravity-sign-in-code" autoComplete="off" spellCheck={false}
							className="min-w-0 flex-1 rounded-sm border border-border bg-background px-2 py-1 font-ui text-xs" />
						<Button type="button" size="xs" variant="outline" disabled={acting} onClick={submitCode} data-testid="antigravity-sign-in-submit">Finish sign-in</Button>
					</div>
				</form>}
				{signIn.phase === "finishing" && <p role="status" className="text-xs text-muted-foreground">Finishing sign-in and reading your Antigravity models…</p>}
				{inFlight && <Button type="button" size="xs" variant="ghost" disabled={acting} onClick={() => void send({ op: "cancel" })} data-testid="antigravity-sign-in-cancel">Cancel</Button>}
				{signIn.error && <p role="alert" className="text-xs text-error">{signIn.error}</p>}
			</div>}
			<div className="flex items-center gap-3">
				<span className="text-xs text-foreground">Allow background use</span>
				<Toggle label="Allow background use" checked={background} disabled={!loaded || saving} onChange={(next) => void save({ enabled, allowBackgroundUse: next })} />
			</div>
			<p className="text-xs leading-relaxed text-muted-foreground">Helper agents (research, graph extraction, figures, PDF reading) and automatic follow-ups may use Antigravity. Their requests count toward your plan.</p>
			<p className="text-xs leading-relaxed text-muted-foreground"><strong className="font-medium">Install Antigravity CLI (`agy`), then sign in here.</strong> LearnHarness runs Google&apos;s unmodified `agy acp` on its own profile, separate from your terminal and other apps; agy stores the sign-in, and LearnHarness never reads it. Requires v{ANTIGRAVITY_MINIMUM_VERSION}+ (1.5.22+ recommended). <a href="https://antigravity.google/docs/getting-started" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">Setup ↗</a></p>
			<p className="text-xs leading-relaxed text-muted-foreground">Google records Antigravity interactions to improve its products unless you turn that off in Antigravity&apos;s settings. Antigravity&apos;s terms and plan limits apply; signing out removes the profile here but does not revoke access at Google.</p>
		</>}
	</div>;
}
