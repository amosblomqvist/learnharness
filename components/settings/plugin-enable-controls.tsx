"use client";

import { Settings } from "lucide-react";
import { usePlugins } from "@/components/plugins";
import type { FrontendPlugin } from "@/components/plugin-manager";
import { pluginDisplayName } from "@/src/core";
import { useT } from "@/components/i18n";
import { Toggle } from "./controls";

/** The installed row and the catalog detail view use the same lifecycle controls. */
export function PluginEnableControls({ plugin, onSettings, settingsWhenDisabled = false }: { plugin: FrontendPlugin; onSettings: () => void; settingsWhenDisabled?: boolean }) {
	const t = useT();
	const { manager, snapshot } = usePlugins();
	const { info } = plugin;
	const name = pluginDisplayName(info, t);
	return <>
		{(info.enabled || settingsWhenDisabled) && <button type="button" aria-label={t("settings.plugins.settingsForAria", { name })} title={t("settings.plugins.settingsForAria", { name })}
			className="flex size-7 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
			onClick={onSettings}><Settings className="size-3.5" aria-hidden="true" /></button>}
		<Toggle label={t("settings.plugins.enableAria", { name })} checked={info.enabled} disabled={!manager || plugin.busy || snapshot.refreshing || (info.origin === "community" && snapshot.communityChanging) || (info.restartRequired && !info.enabled) || (!info.manifest && !info.enabled)} onChange={enabled => void manager?.setEnabled(info.id, enabled)} />
	</>;
}
