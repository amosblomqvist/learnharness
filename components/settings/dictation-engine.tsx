"use client";

import { BUILTIN_DICTATION_ENGINE, FACTORY_SETTINGS, parseDictationEngine } from "@/src/core";
import { SettingsRow, ThinSelect } from "@/components/settings/controls";
import { useDictationActive } from "@/components/dictation-state";
import { useDictationLanguage } from "@/components/dictation-preference";
import { usePlugins } from "@/components/plugins";

/** The saved engine selection (Deepgram until the section says otherwise). */
export function useDictationEngine(): string {
	const { section } = useDictationLanguage();
	return section.engine ?? FACTORY_SETTINGS.dictation.engine;
}

/** Engine picker: the built-in Deepgram engine plus every engine registered
 *  by an enabled plugin. A saved engine whose plugin is not loaded stays
 *  visible as unavailable instead of silently switching. */
export function DictationEngineSetting() {
	const preference = useDictationLanguage();
	const { snapshot } = usePlugins();
	const active = useDictationActive();
	const engine = preference.section.engine ?? FACTORY_SETTINGS.dictation.engine;
	const registered = snapshot.dictationEngines ?? [];
	const selection = parseDictationEngine(engine);
	const missing = selection?.kind === "plugin" && !registered.some((item) => item.key === engine) ? selection : null;
	return <SettingsRow label="Engine" testid="row-dictation-engine" dimmed={active}>
		<ThinSelect
			value={engine}
			ariaLabel="Dictation engine"
			testid="dictation-engine"
			disabled={active || preference.saving || preference.language === undefined}
			onChange={(next) => { void preference.saveEngine(next); }}
		>
			<option value={BUILTIN_DICTATION_ENGINE}>Deepgram</option>
			{registered.map((item) => <option key={item.key} value={item.key}>{item.engine.label} · {item.pluginName}</option>)}
			{missing && <option value={engine}>{missing.engineId} (unavailable)</option>}
		</ThinSelect>
	</SettingsRow>;
}
