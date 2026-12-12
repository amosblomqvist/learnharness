"use client";

import type { FrontendPlugin } from "@/components/plugin-manager";
import type { PluginEntryPoint } from "@/src/core";
import { SettingsRow } from "../controls";
import { useGeneralSettings } from "../general-settings";

const ENTRY_POINT_OPTIONS: readonly { value: PluginEntryPoint; label: string }[] = [
	{ value: "sidebar", label: "Sidebar" },
	{ value: "activities", label: "Activities" },
];

export function PluginEntryPointSetting({ plugin, onEntryPointChange }: { plugin: FrontendPlugin; onEntryPointChange?: (pluginId: string, entryPoint: PluginEntryPoint) => void }) {
	const general = useGeneralSettings();
	const id = plugin.info.id;
	const name = plugin.info.manifest?.name ?? id;
	const value: PluginEntryPoint = general.sidebarPlugins.includes(id) ? "sidebar" : "activities";
	const off = !general.activities;
	const disabled = off || !onEntryPointChange || !general.loaded;
	const noteId = `plugin-entry-point-note-${id}`;
	function choose(next: PluginEntryPoint) {
		if (!onEntryPointChange || next === value) return;
		onEntryPointChange(id, next);
	}
	return <SettingsRow label="Entry point" hint="Where the plugin's entry point appears">
		<div className="flex flex-col items-end gap-1">
			<div role="radiogroup" aria-label={`Entry point for ${name}`} aria-describedby={off ? noteId : undefined} data-testid={`plugin-entry-point-${id}`}
				className="flex gap-1 rounded-lg border border-border/60 bg-muted/30 p-0.5">
				{ENTRY_POINT_OPTIONS.map(option => <button key={option.value} type="button" role="radio" aria-checked={option.value === value}
					data-option-value={option.value} disabled={disabled} onClick={() => choose(option.value)}
					className={`lh-pill border text-xs font-medium transition-colors disabled:opacity-60 ${option.value === value ? "border-border/60 bg-background text-foreground shadow-sm" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
					{option.label}
				</button>)}
			</div>
			{off && <p id={noteId} className="text-xs text-muted-foreground">Turn on Activities in General to use this</p>}
		</div>
	</SettingsRow>;
}
