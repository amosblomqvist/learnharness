"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { ChatGPTStatus } from "@/src/core";
import { ConnectionDialog, ConnectionFooter, ConnectionRow } from "./connection-controls";
import { Button } from "@/components/ui/button";
import { ThinSelect, Toggle } from "./controls";
import { useChatGPTBridge } from "./subscription-client";
import type { CloseOutcome } from "@/components/interaction-layers";
import { translateEn, useT, type Translate } from "@/components/i18n";

// EN mirrors of the settings.chatgpt.* catalog block (i18n wave). The UI
// renders through useT(); these constants stay byte-identical to
// messages/en.json (verify scripts + drift-guard pinned) so the pre-i18n
// text-query assertions stay green without a provider.
export const CHATGPT_NOTICE = "LearnHarness stores your ChatGPT account details and credentials in an unencrypted local file on this device. When this connection is used, relevant conversation context, learning material, and tool results are sent directly to OpenAI. ChatGPT plan limits apply; any additional credits are authorized and managed in ChatGPT, not LearnHarness.";
export function chatGPTNotice(web = false, translate: Translate = translateEn): string { return translate(web ? "settings.chatgpt.privacyNoticeWeb" : "settings.chatgpt.privacyNotice"); }
export const CHATGPT_BACKGROUND_HINT = "Background work counts toward your ChatGPT plan usage.";
const REVOCATION_WARNING = "Account disconnected locally. Remote revocation could not be confirmed.";
// Script-pinned mirrors: the verbatim verify script extracts these two by
// name (constValue regex), so they stay standalone consts even though the UI
// renders through the catalog.
const BACKGROUND_LABEL = "Allow background use for all ChatGPT accounts";
const CONTROL_ERROR = "The ChatGPT connection could not be changed. Try again.";
export const CHATGPT_DISCONNECT_COPY = { title: "Disconnect account?", body: "This removes the saved account and its credentials from this device." };
// EN mirror of every settings.chatgpt.* catalog key the UI renders, keyed by
// the full catalog key. Values stay byte-identical to messages/en.json (the
// drift-guard test pins them); the literals also satisfy the verify script's
// source-presence guards.
export const CHATGPT_UI_EN: Record<string, string> = {
	"settings.chatgpt.brand": "ChatGPT",
	"settings.chatgpt.accountLabel": "ChatGPT account",
	"settings.chatgpt.savedAccountAria": "Saved ChatGPT account",
	"settings.chatgpt.manageAccountAria": "Manage ChatGPT account",
	"settings.chatgpt.rowAccountAria": "ChatGPT account",
	"settings.chatgpt.accountFallback": "ChatGPT account",
	"settings.chatgpt.connect": "Connect",
	"settings.chatgpt.manage": "Manage…",
	"settings.chatgpt.disconnect": "Disconnect",
	"settings.chatgpt.disconnectAccount": "Disconnect account",
	"settings.chatgpt.signInAgain": "Sign in again",
	"settings.chatgpt.addAccounts": "Add accounts",
	"settings.chatgpt.addAnotherAccount": "Add another account or workspace",
	"settings.chatgpt.enableBackground": "Enable background use",
	"settings.chatgpt.continueWith": "Continue with ChatGPT",
	"settings.chatgpt.cancelButton": "Cancel",
	"settings.chatgpt.closeButton": "Close",
	"settings.chatgpt.dismiss": "Dismiss",
	"settings.chatgpt.backgroundLabel": BACKGROUND_LABEL,
	"settings.chatgpt.backgroundHint": "Background work counts toward your ChatGPT plan usage.",
	"settings.chatgpt.disconnectTitle": "Disconnect account?",
	"settings.chatgpt.disconnectBody": "This removes the saved account and its credentials from this device.",
	"settings.chatgpt.disconnectBodyWeb": "This removes the saved account and its credentials from the machine running LearnHarness.",
	"settings.chatgpt.unavailableHint": "ChatGPT sign-in is available only in the desktop app. API-key connections remain available here.",
	"settings.chatgpt.waitingPending": "Waiting for browser sign-in…",
	"settings.chatgpt.openaiPrivacy": "OpenAI privacy",
	"settings.chatgpt.manageUsage": "Manage usage",
	"settings.chatgpt.controlError": CONTROL_ERROR,
	"settings.chatgpt.desktopUnavailable": "The desktop connection is unavailable. Retry when the app is ready.",
	"settings.chatgpt.revocationWarning": REVOCATION_WARNING,
};
const empty: ChatGPTStatus = { available: false, pending: false, allowBackgroundUse: true, activeId: null, accounts: [], error: null };
type Account = ChatGPTStatus["accounts"][number];
type Dialog = { kind: "connect" } | { kind: "manage"; accountId: string; account: Account; confirm?: boolean } | { kind: "warning" };
type LoginAttempt = { generation: number; dialog: Dialog; registration: string; background: boolean; backgroundDirty: boolean; pending: boolean; accountId?: string; phase: "starting" | "pending" | "consent" };
function isStatus(value: unknown): value is ChatGPTStatus {
	if (!value || typeof value !== "object") return false;
	const s = value as ChatGPTStatus;
	return typeof s.available === "boolean" && typeof s.pending === "boolean" && typeof s.allowBackgroundUse === "boolean" && (s.activeId === null || typeof s.activeId === "string") &&
		(s.error === null || typeof s.error === "string") && (s.errorCode === undefined || s.errorCode === null || typeof s.errorCode === "string") && (s.catalogError == null || typeof s.catalogError === "string") && Array.isArray(s.accounts) &&
		s.accounts.every((a) => a && typeof a.id === "string" && typeof a.email === "string" && typeof a.registration === "string" && typeof a.connected === "boolean" && (a.planEnabled === undefined || typeof a.planEnabled === "boolean") && (a.canSignInAgain === undefined || typeof a.canSignInAgain === "boolean"));
}
function replyError(value: unknown, translate: Translate = translateEn): string {
	return value && typeof value === "object" && "error" in value && typeof value.error === "string" ? value.error : translate("settings.chatgpt.controlError");
}
// i18n wave: the revocation warning is identified by its LOCALE-INDEPENDENT
// error code, not its text (the backend writes the warning in the learner's
// locale). The EN-text comparison stays only as a legacy fallback for status
// shapes that predate the errorCode field.
function isRevocation(code: string | null | undefined, text: string | null): boolean {
	return code === "revocation" || (text !== null && text === REVOCATION_WARNING);
}
/** Stable identity of the status error for dismissal bookkeeping: the error
 * code when present, else the error text (legacy shapes). Null when there is
 * no error. Two errors with the same identity dismiss together. */
function errorIdentity(status: ChatGPTStatus): string | null {
	return status.error === null ? null : status.errorCode ?? status.error;
}
const Context = createContext({
	status: empty,
	busy: false,
	error: null as string | null,
	inlineError: null as string | null,
	warning: null as string | null,
	connect: () => {},
	manage: (_id: string) => {},
	select: (_id: string) => {},
	dismissWarning: () => {},
});

/** UI lifetime spans setup's keys → models transition. Only existing safe controls
 * are used; account IDs remain control values, never displayed account labels. */
export function ChatGPTUIProvider({ children }: { children: React.ReactNode }) {
	const bridge = useChatGPTBridge();
	const t = useT();
	const web = typeof window !== "undefined" && bridge !== window.lh?.chatgpt;
	const [status, setStatus] = useState<ChatGPTStatus>(empty);
	const [dialog, setDialog] = useState<Dialog | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	// Dismissal bookkeeping is by error IDENTITY (code, else legacy text), not
	// by rendered text, so a dismissed warning stays dismissed across locales.
	const [dismissedError, setDismissedError] = useState<string | null>(null);
	const [background, setBackground] = useState(true);
	const [backgroundDirty, setBackgroundDirty] = useState(false);
	const [registration, setRegistration] = useState("");
	const operation = useRef<"login" | "cancel" | "change" | "disconnect" | null>(null);
	const generation = useRef(0);
	const statusSequence = useRef(0);
	const mounted = useRef(false);
	const dialogRef = useRef<Dialog | null>(null);
	const statusRef = useRef(status);
	const loginAttempt = useRef<LoginAttempt | null>(null);
	const receive = useRef<(value: unknown) => void>(() => {});
	function showDialog(next: Dialog | null) { dialogRef.current = next; setDialog(next); }
	function publishStatus(value: unknown): ChatGPTStatus | null {
		if (!isStatus(value)) { setError(replyError(value, t)); return null; }
		statusSequence.current++; statusRef.current = value; setStatus(value);
		return value;
	}
	function owns(attempt: LoginAttempt) { return mounted.current && loginAttempt.current === attempt && generation.current === attempt.generation; }
	function finish(attempt: LoginAttempt) {
		if (!owns(attempt)) return;
		loginAttempt.current = null; operation.current = null; setBusy(false);
	}
	async function complete(attempt: LoginAttempt, next: ChatGPTStatus) {
		const account = next.accounts.find((a) => a.id === next.activeId && a.connected);
		if (next.error || !next.available || !account || (attempt.registration && account.id !== attempt.registration)) {
			finish(attempt); setError(next.error || t("settings.chatgpt.controlError")); return;
		}
		attempt.phase = "consent"; attempt.accountId = account.id;
		let replyFailure: string | null = null;
		try {
			if (attempt.backgroundDirty && next.allowBackgroundUse !== attempt.background) {
				operation.current = "change";
				const request = ++statusSequence.current;
				const result: unknown = await bridge!.consent(attempt.background);
				if (!owns(attempt)) return;
				if (!isStatus(result)) { setError(replyError(result, t)); finish(attempt); return; }
				replyFailure = result.error;
				let saved: ChatGPTStatus | null;
				if (request !== statusSequence.current) {
					const refresh = ++statusSequence.current;
					const value: unknown = await bridge!.status();
					if (!owns(attempt)) return;
					saved = refresh === statusSequence.current ? publishStatus(value) : statusRef.current;
				} else saved = publishStatus(result);
				if (!saved) { finish(attempt); return; }
				next = saved;
			}
			if (!owns(attempt)) return;
			const current = next.accounts.find((a) => a.id === account.id && a.id === next.activeId && a.connected);
			if (replyFailure || next.error || next.pending || !next.available || !current || (attempt.backgroundDirty && next.allowBackgroundUse !== attempt.background)) setError(replyFailure || next.error || t("settings.chatgpt.controlError"));
			else if (dialogRef.current === attempt.dialog) showDialog(null);
		} catch { if (owns(attempt)) setError(t("settings.chatgpt.controlError")); }
		finally { finish(attempt); }
	}
	function reconcile(next: ChatGPTStatus, loginReply = false) {
		const attempt = loginAttempt.current;
		if (!attempt || !owns(attempt)) return;
		if (attempt.phase === "consent") {
			if (next.pending || next.error || !next.available || next.activeId !== attempt.accountId || !next.accounts.some((a) => a.id === attempt.accountId && a.connected)) {
				finish(attempt); setError(next.error || t("settings.chatgpt.controlError"));
			}
			return;
		}
		if (next.pending) { attempt.pending = true; attempt.phase = "pending"; return; }
		// login() normally acknowledges pending immediately; verified completion is
		// a later status notification. The acknowledgement itself is not success.
		if (attempt.pending || loginReply) void complete(attempt, next);
	}
	receive.current = (value) => {
		const next = publishStatus(value);
		if (next) reconcile(next);
	};
	useEffect(() => {
		mounted.current = true;
		const refresh = async () => {
			const request = ++statusSequence.current;
			try {
				const next: unknown = await bridge?.status();
				if (next && mounted.current && request === statusSequence.current) receive.current(next);
			} catch { if (mounted.current && request === statusSequence.current) setError(t("settings.chatgpt.desktopUnavailable")); }
		};
		void refresh();
		const off = bridge?.onChange(() => void refresh());
		return () => { mounted.current = false; generation.current++; loginAttempt.current = null; off?.(); };
	}, [bridge]);

	const managed = dialog?.kind === "manage" ? status.accounts.find((a) => a.id === dialog.accountId) ?? dialog.account : undefined;
	const managedPresent = !!managed && status.accounts.some((a) => a.id === managed.id);
	const dismissedIdentity = errorIdentity(status);
	const visibleError = error || (dismissedIdentity !== null && dismissedIdentity !== dismissedError ? status.error : null) || status.catalogError || null;
	const warning = visibleError !== null && isRevocation(status.errorCode, status.error) ? visibleError : null;
	function openConnect(accountId = "") {
		if (operation.current) return;
		setBackground(statusRef.current.allowBackgroundUse);
		setBackgroundDirty(false);
		setRegistration(accountId);
		setError(null);
		setDismissedError(errorIdentity(statusRef.current));
		showDialog({ kind: "connect" });
	}
	function close(): CloseOutcome {
		if (operation.current === "disconnect" || operation.current === "change" || operation.current === "cancel") return "blocked";
		const current = dialogRef.current;
		if (current?.kind === "manage" && current.confirm) { showDialog({ ...current, confirm: false }); setError(null); return "handled-without-close"; }
		const cancel = loginAttempt.current !== null || statusRef.current.pending;
		const intent = ++generation.current;
		const owner = dialogRef.current;
		loginAttempt.current = null;
		if (!cancel) showDialog(null);
		setError(null);
		setDismissedError(errorIdentity(statusRef.current));
		if (cancel) {
			// Keep cancellation serialized even after login's pending IPC reply.
			operation.current = "cancel"; setBusy(true);
			const request = ++statusSequence.current;
			void bridge?.cancel().then(async (value: unknown) => {
				if (!mounted.current || generation.current !== intent) return;
				if (!isStatus(value)) { setError(replyError(value, t)); return; }
				let next: ChatGPTStatus | null;
				if (request !== statusSequence.current) {
					const refresh = ++statusSequence.current;
					const current: unknown = await bridge!.status();
					if (!mounted.current || generation.current !== intent) return;
					next = refresh === statusSequence.current ? publishStatus(current) : statusRef.current;
				} else next = publishStatus(value);
				if (next && !next.pending) {
					// Dismiss only THIS cancellation reply's error, not a newer failure:
					// the identity comes from the reply itself (value), not the re-read
					// status (next). Legacy replies (no errorCode) keep the old text semantics.
					setDismissedError(errorIdentity(value));
					if (dialogRef.current === owner) showDialog(null);
				} else if (next) setError(t("settings.chatgpt.controlError"));
			}).catch(() => { if (mounted.current && generation.current === intent) setError(t("settings.chatgpt.controlError")); }).finally(() => {
				if (mounted.current && generation.current === intent) { operation.current = null; setBusy(false); }
			});
			return "pending";
		}
		return "closed";
	}
	async function control(kind: "change" | "disconnect", action: () => Promise<ChatGPTStatus>, target?: string) {
		if (operation.current) return;
		const intent = ++generation.current;
		const request = ++statusSequence.current;
		const owner = dialogRef.current;
		operation.current = kind;
		setBusy(true); setError(null);
		if (kind === "disconnect") setDismissedError(null);
		try {
			const value: unknown = await action();
			if (!mounted.current || intent !== generation.current) return;
			if (!isStatus(value)) { setError(replyError(value, t)); return; }
			let next: ChatGPTStatus | null;
			if (request !== statusSequence.current) {
				const refresh = ++statusSequence.current;
				const current: unknown = await bridge!.status();
				if (!mounted.current || intent !== generation.current) return;
				next = refresh === statusSequence.current ? publishStatus(current) : statusRef.current;
			} else next = publishStatus(value);
			if (!next) return;
			// Dismissed status warnings belong to an earlier action. Only a new
			// disconnect outcome (or an explicit IPC error envelope above) reopens one.
			const failure = [value.error, next.error].find((message) => message && (kind === "disconnect" || errorIdentity({ ...value, error: message }) !== dismissedError)) ?? null;
			if (kind === "disconnect" && !next.accounts.some((a) => a.id === target)) {
				if (dialogRef.current === owner) {
					if (failure !== null && isRevocation(value.errorCode ?? next.errorCode, failure)) showDialog({ kind: "warning" });
					else if (!failure) showDialog(null);
				}
				setError(failure);
			} else setError(failure || (kind === "disconnect" ? t("settings.chatgpt.controlError") : null));
		} catch { if (mounted.current && intent === generation.current) setError(t("settings.chatgpt.controlError")); }
		finally { if (intent === generation.current) { operation.current = null; if (mounted.current) setBusy(false); } }
	}
	async function login() {
		const owner = dialogRef.current;
		if (!bridge || operation.current || !status.available || status.pending || owner?.kind !== "connect") return;
		const attempt: LoginAttempt = { generation: ++generation.current, dialog: owner, registration, background, backgroundDirty, pending: false, phase: "starting" };
		loginAttempt.current = attempt; operation.current = "login";
		const request = ++statusSequence.current;
		setBusy(true); setError(null); setDismissedError(null);
		try {
			let value: unknown = await bridge.login(registration || undefined);
			if (!owns(attempt) || attempt.phase === "consent") return;
			// Never publish an old acknowledgement over a newer event. If events
			// coalesced past pending before the acknowledgement arrived, read the
			// current backend state after it rather than losing that completion.
			if (request !== statusSequence.current && isStatus(value)) {
				if (value.error) { setError(value.error); finish(attempt); return; }
				attempt.pending = true; attempt.phase = "pending";
				const refresh = ++statusSequence.current;
				value = await bridge.status();
				if (!owns(attempt) || loginAttempt.current?.phase === "consent" || refresh !== statusSequence.current) return;
			}
			const next = publishStatus(value);
			if (!next) { finish(attempt); return; }
			reconcile(next, true);
		} catch { if (owns(attempt)) { setError(t("settings.chatgpt.controlError")); finish(attempt); } }
		// No finally: pending OAuth outlives this IPC promise. Only its status
		// completion, failure, or explicit cancellation releases the attempt.
	}
	const context = {
		status, busy, error: warning ? null : visibleError, inlineError: dialog || warning ? null : visibleError, warning: dialog?.kind === "warning" ? null : warning,
		connect: openConnect,
		manage: (id: string) => {
			const account = statusRef.current.accounts.find((a) => a.id === id);
			if (!operation.current && account) { setError(null); showDialog({ kind: "manage", accountId: id, account }); }
		},
		select: (id: string) => { if (bridge) void control("change", () => bridge.select(id)); },
		dismissWarning: () => { setDismissedError(errorIdentity(status)); setError(null); },
	};
	return <Context.Provider value={context}>
		{children}
		{dialog && <AccountDialog key={`${dialog.kind}:${dialog.kind === "manage" && !!dialog.confirm}`} onClose={close} busy={busy && operation.current !== "login"}>
			<h2 className="text-sm font-semibold text-foreground">{t("settings.chatgpt.brand")}</h2>
			{dialog.kind === "warning" ? <>
				<p role="alert" className="rounded-sm border border-border px-3 py-2 text-xs text-foreground" data-testid="chatgpt-revocation-warning">{t("settings.chatgpt.revocationWarning")}</p>
				<div className="mt-4 flex justify-end"><Button variant="outline" size="sm" onClick={() => { context.dismissWarning(); showDialog(null); }}>{t("settings.chatgpt.dismiss")}</Button></div>
			</> : dialog.kind === "manage" && dialog.confirm ? <div data-testid="chatgpt-disconnect-confirmation">
				<p className="mt-3 text-sm font-semibold text-error">{t("settings.chatgpt.disconnectTitle")}</p>
				<p className="mt-3 text-xs text-foreground">{managed?.email || t("settings.chatgpt.accountFallback")}</p>
				<p className="mt-3 text-xs text-muted-foreground">{web ? t("settings.chatgpt.disconnectBodyWeb") : t("settings.chatgpt.disconnectBody")}</p>
				{context.error && <p role="alert" className="mt-3 text-xs text-error">{context.error}</p>}
				<div className="mt-4 flex items-center justify-end gap-2">
					<Button variant="ghost" size="sm" disabled={busy} onClick={close}>{t("settings.chatgpt.cancelButton")}</Button>
					<Button variant="destructive" size="sm" data-testid="chatgpt-confirm-disconnect" disabled={busy || !managedPresent} onClick={() => bridge && managed && void control("disconnect", () => bridge.disconnect(managed.id), managed.id)}>{t("settings.chatgpt.disconnectAccount")}</Button>
				</div>
			</div> : <>
				{dialog.kind === "connect" ? <>
					{status.accounts.length > 0 && <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
						<ThinSelect ariaLabel={t("settings.chatgpt.savedAccountAria")} value={registration} onChange={setRegistration} disabled={busy || status.pending}
							options={[{ value: "", label: t("settings.chatgpt.addAnotherAccount") }, ...status.accounts.map(a => ({ value: a.id, label: a.email || t("settings.chatgpt.accountFallback") }))]} />
						{registration && <Button variant="ghost" size="xs" disabled={busy} onClick={() => context.manage(registration)}>{t("settings.chatgpt.manage")}</Button>}
					</div>}
					<p className="mt-3 text-xs leading-relaxed text-muted-foreground" data-testid="chatgpt-privacy-notice">{chatGPTNotice(web, t)}</p>
				</> : null}
				<div className={`mt-4 flex items-center gap-3 text-xs text-foreground ${busy && operation.current === "change" && status.available && !status.pending ? "[&>button:disabled]:cursor-auto" : ""}`} data-testid="chatgpt-global-background">
					<Toggle label={t("settings.chatgpt.backgroundLabel")} checked={dialog.kind === "connect" ? background : status.allowBackgroundUse} disabled={busy || status.pending || !status.available} onChange={(enabled) => {
						if (dialog.kind === "connect") { setBackground(enabled); setBackgroundDirty(true); }
						else if (bridge) void control("change", () => bridge.consent(enabled));
					}} />
					<span>{t("settings.chatgpt.backgroundLabel")}<span className="mt-1 block leading-relaxed text-muted-foreground">{t("settings.chatgpt.backgroundHint")}</span></span>
				</div>
				<div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
					<a href="https://openai.com/policies/privacy-policy/" target="_blank" rel="noreferrer" className="underline underline-offset-2">{t("settings.chatgpt.openaiPrivacy")}</a>
					<a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer" className="underline underline-offset-2">{t("settings.chatgpt.manageUsage")}</a>
				</div>
				{!status.available && <p className="mt-3 text-xs text-muted-foreground">{t("settings.chatgpt.unavailableHint")}</p>}
				{status.pending && <p role="status" className="mt-3 text-xs text-muted-foreground">{t("settings.chatgpt.waitingPending")}</p>}
				{context.error && <p role="alert" className="mt-3 text-xs text-error">{context.error}</p>}
				{dialog.kind === "manage" && managed && <div className="mt-4 flex flex-wrap items-center justify-between gap-3" data-testid="chatgpt-account-strip">
					<div data-testid="chatgpt-managed-identity" className="flex min-w-0 items-center gap-2 text-xs text-foreground">
						{status.accounts.length > 1 && managedPresent && !busy ? <ThinSelect ariaLabel={t("settings.chatgpt.manageAccountAria")} value={managed.id} onChange={context.manage}
							options={status.accounts.map(a => ({ value: a.id, label: a.email || t("settings.chatgpt.accountFallback") }))} /> : <span className="break-all">{managed.email || t("settings.chatgpt.accountFallback")}</span>}
					</div>
					<Button variant="ghost" size="sm" data-testid="chatgpt-add-accounts" className="cursor-pointer text-muted-foreground disabled:cursor-not-allowed" onClick={() => openConnect()} disabled={busy || status.pending || !status.available}>{t("settings.chatgpt.addAccounts")}</Button>
				</div>}
				<ConnectionFooter testid="chatgpt-account-footer" leading={dialog.kind === "manage" && <div data-testid="chatgpt-account-actions">
					<Button variant="ghost" size="sm" className="cursor-pointer text-error hover:bg-error/10 hover:text-error" data-testid="chatgpt-disconnect" disabled={busy || status.pending || !managedPresent} onClick={() => showDialog({ ...dialog, confirm: true })}>{t("settings.chatgpt.disconnect")}</Button>
				</div>}>
					{dialog.kind === "manage" && managedPresent && managed && !managed.connected && managed.canSignInAgain === true && status.available && <Button variant="outline" size="sm" disabled={busy || status.pending || !status.available} onClick={() => openConnect(managed.id)}>{t("settings.chatgpt.signInAgain")}</Button>}
					<Button variant={dialog.kind === "manage" ? "outline" : "ghost"} size="sm" onClick={close} disabled={busy && operation.current !== "login"}>{dialog.kind === "connect" ? t("settings.chatgpt.cancelButton") : t("settings.chatgpt.closeButton")}</Button>
					{dialog.kind === "connect" && <ContinueButton onClick={() => void login()} disabled={!status.available || busy || status.pending} testid="chatgpt-proceed" />}
				</ConnectionFooter>
			</>}
		</AccountDialog>}
	</Context.Provider>;
}

function ContinueButton({ onClick, disabled, testid = "chatgpt-login" }: { onClick: () => void; disabled: boolean; testid?: string }) {
	const t = useT();
	return <Button type="button" variant="outline" size="sm" data-testid={testid} onClick={onClick} disabled={disabled} className="cursor-pointer disabled:cursor-not-allowed">
		{/* Official unmodified mark; existing secondary button hover/focus treatment. */}
		{/* eslint-disable-next-line @next/next/no-img-element */}
		<img src="/siwc/chatgpt-logo-white.svg" width="16" height="16" alt="" aria-hidden="true" />
		{t("settings.chatgpt.continueWith")}
	</Button>;
}

function AccountDialog({ children, onClose, busy }: { children: React.ReactNode; onClose: () => CloseOutcome; busy: boolean }) {
	const t = useT();
	return <ConnectionDialog label={t("settings.chatgpt.accountLabel")} testid="chatgpt-account-dialog" backdropTestid="chatgpt-dialog-backdrop" onClose={onClose} busy={busy}>{children}</ConnectionDialog>;
}

/** Shared compact settings/setup row; account selection precedes the quiet action. */
export function ChatGPTConnection({ labelClassName }: { setup?: boolean; labelClassName?: string } = {}) {
	const ui = useContext(Context);
	const t = useT();
	const active = ui.status.accounts.find((a) => a.id === ui.status.activeId && a.connected);
	const accounts = ui.status.accounts.filter((a) => a.connected);
	return <div className="flex flex-col gap-2" data-testid="chatgpt-connection">
		<ConnectionRow label={t("settings.chatgpt.brand")} labelClassName={labelClassName} actionTestid={active ? undefined : "chatgpt-login"} action={active ? t("settings.chatgpt.manage") : t("settings.chatgpt.connect")} actionVariant={active ? "ghost" : "outline"} disabled={!ui.status.available || ui.busy || ui.status.pending} onAction={() => active ? ui.manage(active.id) : ui.connect()}>
			{active && <ThinSelect ariaLabel={t("settings.chatgpt.rowAccountAria")} value={active.id} disabled={ui.busy || ui.status.pending} onChange={ui.select}
				options={accounts.map(a => ({ value: a.id, label: a.email || t("settings.chatgpt.accountFallback") }))} />}
		</ConnectionRow>
		{ui.inlineError && <p role="alert" className="text-xs text-error">{ui.inlineError}</p>}
		{ui.warning && <div role="alert" data-testid="chatgpt-revocation-warning" className="rounded-sm border border-border px-3 py-2 text-xs text-muted-foreground">{ui.warning}<button type="button" className="ml-2 cursor-pointer underline underline-offset-2" onClick={ui.dismissWarning}>{t("settings.chatgpt.dismiss")}</button></div>}
	</div>;
}

/** Contextual consent discovery belongs beside background model choices only. */
export function ChatGPTBackgroundAccess({ provider }: { provider: string | undefined }) {
	const ui = useContext(Context);
	const t = useT();
	const account: Account | undefined = ui.status.accounts.find((a) => a.id === ui.status.activeId && a.connected);
	if (provider !== "chatgpt" || !account || ui.status.allowBackgroundUse) return null;
	return <Button type="button" size="xs" variant="ghost" className="cursor-pointer" disabled={ui.busy} onClick={() => ui.manage(account.id)}>{t("settings.chatgpt.enableBackground")}</Button>;
}