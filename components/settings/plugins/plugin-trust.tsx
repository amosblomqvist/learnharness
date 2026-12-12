"use client";

import { useState, type ReactNode } from "react";
import { HostDialog } from "@/components/host-dialog";
import { usePlugins } from "@/components/plugins";
import { Button } from "@/components/ui/button";

export const PLUGIN_TRUST_WARNING = "Community plugins run unreviewed third-party code. They are not sandboxed and can read or change local files, including your chats and credentials, and make network requests.";

/** Restricted-mode state shared by the list banner and Advanced. Community plugins are only known once the first response arrives. */
export function useRestrictedMode() {
	const { manager, snapshot } = usePlugins();
	const allowed = snapshot.communityEnabled === true;
	const restricted = !snapshot.loading && !allowed;
	const busy = snapshot.loading || !!snapshot.communityChanging || (!allowed && (!!snapshot.refreshing || snapshot.plugins.some(plugin => plugin.busy)));
	return { allowed, restricted, busy, setEnabled: (enabled: boolean) => void manager?.setCommunityEnabled(enabled), canAct: !!manager && !busy };
}

export function RestrictedModeRetry({ className }: { className?: string }) {
	const { manager, snapshot } = usePlugins();
	if (!snapshot.communityModeError) return null;
	return <div role="alert" className={className}>
		<p>{snapshot.communityModeError}</p>
		<Button variant="outline" size="sm" disabled={!manager || snapshot.communityChanging} onClick={() => void manager?.setCommunityEnabled(false)}>Retry</Button>
	</div>;
}

/** The shared error line; hides the community-mode error, which RestrictedModeRetry shows. */
export function PluginsError() {
	const { snapshot } = usePlugins();
	if (!snapshot.error || snapshot.error === snapshot.communityModeError) return null;
	return <p role="alert" className="text-xs text-destructive">{snapshot.error}</p>;
}

/** The confirmation before community plugins are turned on. */
function CommunityPluginsConfirm({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
	return <HostDialog open aria-label="Turn on community plugins" onClose={() => { onCancel(); return "closed"; }}
		backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80" }}
		frame={<div data-testid="community-plugins-confirm" onClick={event => event.stopPropagation()} className="w-[28rem] max-w-[calc(100vw-2rem)] rounded-xl border bg-card p-5 shadow-xl" />}>
		<h2 className="text-sm font-semibold">Turn on community plugins?</h2>
		<p className="mt-2 text-sm text-muted-foreground">{PLUGIN_TRUST_WARNING}</p>
		<p className="mt-2 text-sm text-muted-foreground">Plugins you enabled before will start again.</p>
		<div className="mt-4 flex justify-end gap-2">
			<Button type="button" variant="ghost" data-testid="community-plugins-confirm-cancel" onClick={onCancel}>Cancel</Button>
			<Button type="button" data-testid="community-plugins-confirm-ok" onClick={onConfirm}>Turn on</Button>
		</div>
	</HostDialog>;
}

/** `request()` opens the confirmation; confirming turns community plugins on. Render `dialog` anywhere in the caller. */
export function useTurnOnCommunityPlugins(): { request: () => void; dialog: ReactNode } {
	const { manager, snapshot } = usePlugins();
	const [open, setOpen] = useState(false);
	return {
		request: () => setOpen(true),
		dialog: open && snapshot.communityEnabled !== true ? <CommunityPluginsConfirm onCancel={() => setOpen(false)} onConfirm={() => { setOpen(false); void manager?.setCommunityEnabled(true); }} /> : null,
	};
}
