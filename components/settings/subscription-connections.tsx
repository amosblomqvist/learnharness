"use client";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { NATIVE_SUBSCRIPTIONS, type NativeSubscriptionProviderId, type NativeSubscriptionStatus } from "@/src/core";
import { Button } from "@/components/ui/button";
import { notifySettingsSaved } from "@/components/settings-signal";
import { ConnectionDialog, ConnectionFooter, ConnectionRow } from "./connection-controls";
import { ChatGPTConnection } from "./chatgpt-connection";
import { ThinSelect, Toggle } from "./controls";
import { useNativeSubscriptionBridge } from "./subscription-client";
import type { CloseOutcome } from "@/components/interaction-layers";
import { translateEn, useT, type Translate } from "@/components/i18n";

// EN mirrors of the settings.subscriptions.* catalog block (i18n wave). The
// UI renders through useT(); these constants stay byte-identical to
// messages/en.json (drift-guard pinned) so the pre-i18n text-query
// assertions stay green without a provider.
export const COPILOT_POLICY_NOTICE = "Pi's native Copilot sign-in may enable additional models whose policy is not yet configured. Models explicitly disabled by policy are not enabled. Organization restrictions still apply.";
export const SUBSCRIPTION_BACKGROUND_HINT = "Allow LearnHarness helper agents and automatic follow-ups to use this connection.";
const CONTROL_ERROR = "The connection could not be changed. Try again.";
// EN mirror of every settings.subscriptions.* catalog key the UI renders,
// keyed by the full catalog key. Values stay byte-identical to
// messages/en.json (the drift-guard test pins them).
export const SUBSCRIPTIONS_UI_EN: Record<string, string> = {
	"settings.subscriptions.copilotPolicyNotice": COPILOT_POLICY_NOTICE,
	"settings.subscriptions.backgroundHint": SUBSCRIPTION_BACKGROUND_HINT,
	"settings.subscriptions.privacyNotice": "Your prompts, tool results, and relevant session context are sent to {label} to run the work you select. Credentials are stored locally in an owner-only plaintext file. Provider terms, data-use policies, and plan limits apply. This connection never falls back to an API key.",
	"settings.subscriptions.privacyNoticeWeb": "Your prompts, tool results, and relevant session context are sent to {label} to run the work you select. Credentials are stored on the machine running LearnHarness in an owner-only plaintext file. Provider terms, data-use policies, and plan limits apply. This connection never falls back to an API key.",
	"settings.subscriptions.disconnectTitle": "Disconnect {label}?",
	"settings.subscriptions.disconnectBody": "Disconnect {label} from LearnHarness? This stops work using this connection and removes its saved credentials from this device. It does not cancel your subscription or revoke access at the provider. Saved model choices will remain unavailable until you reconnect or change them.",
	"settings.subscriptions.disconnectBodyWeb": "Disconnect {label} from LearnHarness? This stops work using this connection and removes its saved credentials from the machine running LearnHarness. It does not cancel your subscription or revoke access at the provider. Saved model choices will remain unavailable until you reconnect or change them.",
	"settings.subscriptions.controlError": CONTROL_ERROR,
	"settings.subscriptions.desktopUnavailable": "The desktop connection is unavailable. Retry when the app is ready.",
	"settings.subscriptions.signInIncomplete": "Sign-in did not complete. Try connecting again.",
	"settings.subscriptions.browserOpenFailed": "The browser could not be opened. Try again.",
	"settings.subscriptions.dialogAria": "{label} connection",
	"settings.subscriptions.allowBackgroundUse": "Allow background use",
	"settings.subscriptions.desktopRequiredHint": "Subscription sign-in requires the desktop app's private server connection. API-key connections remain available here.",
	"settings.subscriptions.deviceCodePrefix": "Device code: ",
	"settings.subscriptions.openBrowser": "Open browser",
	"settings.subscriptions.selectOption": "Select…",
	"settings.subscriptions.continueButton": "Continue",
	"settings.subscriptions.disconnectButton": "Disconnect",
	"settings.subscriptions.retryButton": "Retry",
	"settings.subscriptions.signInAgain": "Sign in again",
	"settings.subscriptions.cancelButton": "Cancel",
	"settings.subscriptions.closeButton": "Close",
	"settings.subscriptions.connectButton": "Connect",
	"settings.subscriptions.manageButton": "Manage…",
	"settings.subscriptions.enableBackground": "Enable background use",
};
export function subscriptionNotice(label: string, web = false, translate: Translate = translateEn): string { return translate(web ? "settings.subscriptions.privacyNoticeWeb" : "settings.subscriptions.privacyNotice", { label }); }
export function subscriptionDisconnectCopy(label: string, web = false, translate: Translate = translateEn): string { return translate(web ? "settings.subscriptions.disconnectBodyWeb" : "settings.subscriptions.disconnectBody", { label }); }
export function emptySubscriptionStatus(providerId: NativeSubscriptionProviderId): NativeSubscriptionStatus { return { providerId, available: false, connected: false, pending: false, allowBackgroundUse: true, connectionId: null, epoch: 0, authorityRevision: 0, revision: 0 }; }
const Context = createContext({ statuses: [] as NativeSubscriptionStatus[], busy: false, open: (_providerId: NativeSubscriptionProviderId) => {} });

export function NativeSubscriptionUIProvider({ children }: { children: React.ReactNode }) {
	const t = useT();
	const bridge = useNativeSubscriptionBridge();
	const web = typeof window !== "undefined" && bridge !== window.lh?.subscriptions;
	const [statuses, setStatuses] = useState<NativeSubscriptionStatus[]>([]);
	const [dialog, setDialog] = useState<NativeSubscriptionProviderId | null>(null);
	const [view, setView] = useState<"notice" | "connection" | "manage">("notice");
	const [confirm, setConfirm] = useState(false), [background, setBackground] = useState(true), [backgroundDirty, setBackgroundDirty] = useState(false), [promptValue, setPromptValue] = useState("");
	const [operation, setOperation] = useState<"login" | "control" | null>(null), [error, setError] = useState<string | null>(null);
	const mounted = useRef(false), sequence = useRef(0), generation = useRef(0), statusesRef = useRef(statuses);
	const descriptor = NATIVE_SUBSCRIPTIONS.find((p) => p.providerId === dialog);
	const status = statuses.find((s) => s.providerId === dialog) ?? (dialog ? emptySubscriptionStatus(dialog) : undefined);
	const interaction = status?.interaction, prompt = interaction?.prompt;
	const management = view === "manage";
	const busy = operation === "control" || status?.committing === true;
	async function refresh() {
		const request = ++sequence.current;
		try {
			const values = await bridge?.status();
			if (!mounted.current || request !== sequence.current || !Array.isArray(values)) return;
			const accepted = NATIVE_SUBSCRIPTIONS.map(({ providerId }) => {
				const next = values.find((s) => s.providerId === providerId), old = statusesRef.current.find((s) => s.providerId === providerId);
				return next && (!old || next.revision >= old.revision) ? next : old ?? emptySubscriptionStatus(providerId);
			});
			statusesRef.current = accepted; setStatuses(accepted);
		} catch { if (mounted.current && request === sequence.current) setError(t("settings.subscriptions.desktopUnavailable")); }
	}
	useEffect(() => {
		mounted.current = true; void refresh();
		const off = bridge?.onChange(() => { void refresh(); notifySettingsSaved("keys"); });
		return () => { mounted.current = false; generation.current++; off?.(); };
		// The root-lifetime subscriber reads current state through refs.
	}, [bridge]);
	useEffect(() => { setPromptValue(""); }, [prompt?.id]);
	function open(providerId: NativeSubscriptionProviderId) {
		if (operation || statusesRef.current.some((s) => s.pending)) return;
		generation.current++; setError(null); setConfirm(false); setBackgroundDirty(false);
		const current = statusesRef.current.find((s) => s.providerId === providerId);
		setBackground(current?.allowBackgroundUse ?? true); setView(current?.connectionId ? "manage" : "notice"); setDialog(providerId);
	}
	async function control(action: () => Promise<void>, close = false) {
		if (busy) return;
		const owner = ++generation.current; setOperation("control"); setError(null);
		try { await action(); await refresh(); if (mounted.current && owner === generation.current && close) setDialog(null); }
		catch { if (mounted.current && owner === generation.current) setError(t("settings.subscriptions.controlError")); }
		finally { if (mounted.current && owner === generation.current) setOperation(null); }
	}
	function close(): CloseOutcome {
		if (!dialog || busy) return "blocked";
		if (confirm) { setConfirm(false); setError(null); return "handled-without-close"; }
		if ((status?.pending || operation === "login") && bridge) { void control(() => bridge.cancel(dialog), true); return "pending"; }
		generation.current++; setDialog(null); setError(null);
		return "closed";
	}
	function beginSignIn() {
		if (operation || busy || !status) return;
		generation.current++; setError(null); setConfirm(false); setBackground(status.allowBackgroundUse); setBackgroundDirty(false); setView("notice");
	}
	async function login() {
		if (!dialog || !bridge || operation || !status?.available) return;
		const owner = ++generation.current; setOperation("login"); setError(null);
		try { await bridge.login(dialog, backgroundDirty ? background : undefined); await refresh(); if (mounted.current && generation.current === owner) setDialog(null); }
		catch { if (mounted.current && generation.current === owner) setError(t("settings.subscriptions.signInIncomplete")); }
		finally { if (mounted.current && generation.current === owner) setOperation(null); }
	}
	return <Context.Provider value={{ statuses, busy: !!operation, open }}>
		{children}
		{dialog && descriptor && status && <ConnectionDialog key={`${dialog}:${view}:${confirm}`} label={t("settings.subscriptions.dialogAria", { label: descriptor.label })} testid="subscription-connection-dialog" backdropTestid="subscription-dialog-backdrop" busy={busy} onClose={close}>
			<h2 className="text-sm font-semibold text-foreground">{descriptor.label}</h2>
			{confirm ? <>
				<p className="mt-3 text-sm font-semibold text-error">{t("settings.subscriptions.disconnectTitle", { label: descriptor.label })}</p>
				<p className="mt-3 text-xs leading-relaxed text-muted-foreground">{subscriptionDisconnectCopy(descriptor.label, web, t)}</p>
			</> : view === "notice" ? <>
				<p className="mt-3 text-xs leading-relaxed text-muted-foreground" data-testid="subscription-privacy-notice">{subscriptionNotice(descriptor.label, web, t)}</p>
				{dialog === "github-copilot" && <p className="mt-3 text-xs leading-relaxed text-muted-foreground" data-testid="copilot-policy-notice">{t("settings.subscriptions.copilotPolicyNotice")}</p>}
			</> : <>
				<div className="mt-4 flex items-center gap-3 text-xs text-foreground">
					<Toggle label={t("settings.subscriptions.allowBackgroundUse")} checked={management ? status.allowBackgroundUse : background} disabled={busy || !!operation || status.pending || !status.available} onChange={(enabled) => { setBackground(enabled); if (management && bridge) void control(() => bridge.consent(dialog, enabled)); else setBackgroundDirty(true); }} />
					<span>{t("settings.subscriptions.allowBackgroundUse")}<span className="mt-1 block leading-relaxed text-muted-foreground">{t("settings.subscriptions.backgroundHint")}</span></span>
				</div>
				{!status.available && <p className="mt-3 text-xs text-muted-foreground">{t("settings.subscriptions.desktopRequiredHint")}</p>}
				{view === "connection" && interaction && <div className="mt-3 space-y-3 text-xs" data-testid="subscription-login-interaction">
					{interaction.progress && <p role="status" className="text-muted-foreground">{interaction.progress}</p>}
					{interaction.userCode && <p>{t("settings.subscriptions.deviceCodePrefix")}<code className="select-text font-mono">{interaction.userCode}</code></p>}
					{interaction.browser && <Button variant="outline" size="sm" disabled={busy} onClick={() => bridge && void bridge.open(dialog, interaction.attemptId, interaction.browser!.id).catch(() => setError(t("settings.subscriptions.browserOpenFailed")))}>{t("settings.subscriptions.openBrowser")}</Button>}
					{prompt && <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); if (bridge) void bridge.respond(dialog, interaction.attemptId, prompt.id, promptValue).catch(() => setError(t("settings.subscriptions.controlError"))); }}>
						<label className="block" htmlFor="subscription-auth-prompt">{prompt.message}</label>
						{prompt.type === "select" ? <ThinSelect id="subscription-auth-prompt" ariaLabel={prompt.message} value={promptValue} onChange={setPromptValue} disabled={busy} className="w-full" options={[{ value: "", label: t("settings.subscriptions.selectOption"), disabled: true }, ...(prompt.options ?? []).map(option => ({ value: option.id, label: option.label }))]} /> : <input id="subscription-auth-prompt" type={prompt.type === "secret" ? "password" : "text"} autoComplete="off" value={promptValue} placeholder={prompt.placeholder} onChange={(event) => setPromptValue(event.target.value)} className="w-full rounded-sm border border-border bg-background px-2 py-1.5" />}
						<Button type="submit" variant="outline" size="sm" disabled={busy || (prompt.type === "select" && !promptValue)}>{t("settings.subscriptions.continueButton")}</Button>
					</form>}
				</div>}
			</>}
			{(error || status.error) && <p role="alert" className="mt-3 text-xs text-error">{error || status.error}</p>}
			<ConnectionFooter testid="subscription-connection-footer" leading={!confirm && management && status.connectionId && !status.pending && <Button variant="ghost" size="sm" className="cursor-pointer text-error hover:bg-error/10 hover:text-error" disabled={busy || !!operation} onClick={() => setConfirm(true)}>{t("settings.subscriptions.disconnectButton")}</Button>}>
				{!confirm && management && status.connectionId && status.available && !status.connected && !!status.error && !status.pending && <>
					{status.error && <Button variant="outline" size="sm" disabled={busy || !!operation} onClick={() => bridge && void control(() => bridge.retry(dialog))}>{t("settings.subscriptions.retryButton")}</Button>}
					<Button variant="outline" size="sm" disabled={!status.available || busy || !!operation} onClick={beginSignIn}>{t("settings.subscriptions.signInAgain")}</Button>
				</>}
				<Button variant={!confirm && management ? "outline" : "ghost"} size="sm" disabled={busy} onClick={close}>{confirm || !management ? t("settings.subscriptions.cancelButton") : t("settings.subscriptions.closeButton")}</Button>
				{confirm ? <Button variant="destructive" size="sm" disabled={busy} onClick={() => bridge && void control(() => bridge.disconnect(dialog), true)}>{t("settings.subscriptions.disconnectButton")}</Button> : view === "notice" ? <Button variant="outline" size="sm" disabled={!status.available || !!operation} onClick={() => setView("connection")}>{t("settings.subscriptions.continueButton")}</Button> : view === "connection" && <Button variant="outline" size="sm" disabled={!status.available || !!operation || status.pending} onClick={() => void login()}>{t("settings.subscriptions.connectButton")}</Button>}
			</ConnectionFooter>
		</ConnectionDialog>}
	</Context.Provider>;
}

export function NativeSubscriptionConnection({ providerId, labelClassName }: { providerId: NativeSubscriptionProviderId; labelClassName?: string }) {
	const t = useT();
	const ui = useContext(Context), descriptor = NATIVE_SUBSCRIPTIONS.find((p) => p.providerId === providerId)!;
	const status = ui.statuses.find((s) => s.providerId === providerId) ?? emptySubscriptionStatus(providerId);
	return <div className="flex flex-col gap-2" data-testid={`${providerId}-connection`}>
		<ConnectionRow label={descriptor.label} labelClassName={labelClassName} action={status.connectionId ? t("settings.subscriptions.manageButton") : t("settings.subscriptions.connectButton")} actionVariant={status.connectionId ? "ghost" : "outline"} disabled={ui.busy || !status.available || ui.statuses.some((s) => s.pending)} onAction={() => ui.open(providerId)} />
		{status.error && <p role="alert" className="text-xs text-error">{status.error}</p>}
	</div>;
}
export function SubscriptionConnections() {
	const labelClassName = "font-prose text-(length:--lh-prose-size) text-foreground";
	return <div className="space-y-3" data-testid="subscription-connections"><ChatGPTConnection labelClassName={labelClassName} />{NATIVE_SUBSCRIPTIONS.map((p) => <NativeSubscriptionConnection key={p.providerId} providerId={p.providerId} labelClassName={labelClassName} />)}</div>;
}
export function NativeSubscriptionBackgroundAccess({ provider }: { provider: string | undefined }) {
	const t = useT();
	const ui = useContext(Context), descriptor = NATIVE_SUBSCRIPTIONS.find((p) => p.logicalId === provider);
	const status = ui.statuses.find((s) => s.providerId === descriptor?.providerId);
	if (!descriptor || !status?.connected || status.allowBackgroundUse) return null;
	return <Button type="button" size="xs" variant="ghost" disabled={ui.busy} onClick={() => ui.open(descriptor.providerId)}>{t("settings.subscriptions.enableBackground")}</Button>;
}
