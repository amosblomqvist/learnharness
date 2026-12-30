"use client";

import Link from "next/link";
import { useRef } from "react";
import { usePathname } from "next/navigation";
import { SurfaceRegion, usePageSurfaceBoundary } from "./plugin-surfaces";
import { RightPanelRegion, RightPanelRevealButton } from "./right-panel";
import { PluginMountPoint, usePlugins } from "@/components/plugins";
import { SettingsIcon } from "lucide-react";
import { TopBarRecordingSign } from "@/components/recording-sign";
import { TopBar } from "@/components/top-bar";
import { PluginTopBarActions } from "@/components/plugin-chrome";
import { usePluginShortcutPage } from "@/components/plugin-shortcuts";
import { Hint } from "@/components/ui/hint";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { Button } from "@/components/ui/button";
import { pluginDisplayName } from "@/src/core";
import { useT } from "@/components/i18n";

export function PluginViewScreen({ pluginId, viewId }: { pluginId: string; viewId: string }) {
	const t = useT();
	const { snapshot } = usePlugins();
	const { open } = useSettingsDialog();
	const pathname = usePathname();
	const bodyRef = useRef<HTMLDivElement>(null);
	const frameRef = useRef<HTMLDivElement>(null);
	const panelRef = useRef<HTMLElement>(null);
	const viewPath = `/plugins/${encodeURIComponent(pluginId)}/${encodeURIComponent(viewId)}`;
	const plugin = snapshot.plugins.find(item => item.info.id === pluginId);
	const view = plugin?.views.find(item => item.id === viewId);
	const loading = snapshot.loading || plugin?.phase === "loading";
	const surfaceTarget = usePageSurfaceBoundary({ active: pathname === viewPath, viewKey: viewPath, bodyRef, frameRef, panelRef,
		panelView: ["plugin-view", pluginId, viewId], panelAvailable: !loading && !!view && !!plugin?.info.enabled });
	usePluginShortcutPage(viewPath, () => view && plugin?.info.enabled && pathname === viewPath
		? { surface: "plugin-view", pluginId, viewId } : undefined);
	const unavailable = !plugin ? t("pluginChromeMeta.pluginNotInstalled") : !plugin.info.enabled ? t("pluginChromeMeta.pluginDisabled") : t("pluginChromeMeta.pluginViewUnavailable");
	return <div ref={frameRef} data-page-frame="" className="flex h-dvh min-w-0">
		<div data-lh-panel="main" className="relative flex min-w-0 flex-1 flex-col">
		<TopBar companionReveal={<RightPanelRevealButton target={surfaceTarget} />}>
			<h1 data-plugin-chrome-title className="min-w-0 truncate font-title text-3xl tracking-tight">{view?.name ?? (plugin?.info.manifest?.name ? pluginDisplayName(plugin.info, t) : undefined) ?? t("pluginChromeMeta.pluginHeading")}</h1>
			<div className="min-w-4 flex-1" aria-hidden="true" />
			<TopBarRecordingSign />
			<PluginTopBarActions context={{ placement: "top-bar", surface: "plugin-view", pluginId, viewId }}
				surfaceTarget={!loading && view && plugin?.info.enabled ? surfaceTarget : undefined} />
			<Hint label={t("pluginChromeMeta.pluginSettings")} side="bottom">
				<Button variant="ghost" size="icon" aria-label={t("pluginChromeMeta.pluginSettings")} title={t("pluginChromeMeta.pluginSettings")} className="shrink-0" onClick={() => open(`plugin:${pluginId}`)}><SettingsIcon className="size-4" /></Button>
			</Hint>
		</TopBar>
		<div ref={bodyRef} data-page-main-body="" className="relative flex min-h-0 min-w-0 flex-1">
			<div data-plugin-view-scroll="" className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
				{snapshot.error && <p role="alert" className="px-5 py-3 text-xs text-destructive">{snapshot.error}</p>}
				{plugin?.error && <p role="alert" className="px-5 py-3 text-xs text-destructive">{plugin.error}</p>}
				{loading ? <p role="status" className="px-5 py-4 text-xs text-muted-foreground">{t("pluginChromeMeta.loadingPlugin")}</p>
					: view && plugin?.info.enabled ? <PluginMountPoint key={`${pluginId}/${viewId}/${plugin.info.revision}`} pluginId={pluginId} mount={view.mount} label={view.name} />
						: <div className="px-5 py-4 text-sm text-muted-foreground"><p>{unavailable}</p><Link href="/" className="mt-3 inline-block underline">{t("pluginChromeMeta.backToHome")}</Link></div>}
			</div>
			<SurfaceRegion target={surfaceTarget} />
		</div>
		</div>
		<RightPanelRegion regionRef={panelRef} />
	</div>;
}
