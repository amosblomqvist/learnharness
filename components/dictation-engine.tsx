"use client";

import {
	BUILTIN_DICTATION_ENGINE, DICTATION_LANGUAGES,
	type DictationEngine, type PluginDictationEngine,
} from "@/src/core";
import { MenuShell } from "@/components/menu-shell";
import { useSettingsPopup } from "@/components/settings/popup";
import { Hint } from "@/components/ui/hint";
import { SettingsMenuTrigger, SettingsRow } from "@/components/settings/controls";
import { useDictationActive } from "@/components/dictation-state";
import { useDictationPreference } from "@/components/dictation-preference";
import { usePlugins } from "@/components/plugins";

interface EngineChoice {
	id: DictationEngine;
	label: string;
	/** Absent for the built-in engine, which serves every listed language. */
	languages?: readonly string[];
}

const CLOUD: EngineChoice = { id: BUILTIN_DICTATION_ENGINE, label: "Deepgram (cloud)" };

function languageLabel(code: string | undefined): string {
	return DICTATION_LANGUAGES.find((item) => item.code === code)?.label ?? "this language";
}

/** The engine preference earns a row only once a second engine exists: a
 *  one-option picker is noise, and a keyless install keeps the Deepgram hint
 *  as its single call to action. */
export function DictationEngineSetting() {
	const installed = usePlugins().snapshot.dictationEngines ?? [];
	return installed.length === 0 ? null : <DictationEngineRow installed={installed} />;
}

function DictationEngineRow({ installed }: { installed: readonly { engine: PluginDictationEngine }[] }) {
	const preference = useDictationPreference();
	const active = useDictationActive();
	return <SettingsRow label="Engine" testid="row-dictation-engine" dimmed={active}>
		<DictationEnginePicker preference={preference} installed={installed} disabled={active} />
	</SettingsRow>;
}

function DictationEnginePicker({ preference, installed, disabled }: {
	preference: ReturnType<typeof useDictationPreference>;
	installed: readonly { engine: PluginDictationEngine }[];
	disabled: boolean;
}) {
	const { language, engine, saving, error, load, save } = preference;
	const popup = useSettingsPopup("dictation-engine-menu", disabled);
	const { open, triggerRef } = popup;
	const options: EngineChoice[] = [
		CLOUD,
		...installed.map(({ engine }) => ({ id: engine.id as DictationEngine, label: engine.label, languages: engine.languages })),
	];
	const current = options.find((option) => option.id === engine) ?? CLOUD;
	/** The language stays the single user choice: an engine that cannot serve it
	 *  is refused while picking rather than failing when recording starts. */
	const blocked = language !== undefined && current.languages !== undefined && !current.languages.includes(language)
		? `This engine cannot transcribe ${languageLabel(language)}`
		: null;

	const pick = async (choice: EngineChoice) => {
		if (disabled || saving) return;
		if (await save({ engine: choice.id })) popup.close();
	};

	return <>
		<Hint label={error ?? blocked ?? `Dictation engine: ${current.label}`} side="top">
			<SettingsMenuTrigger
				ref={triggerRef}
				value={current.label}
				data-testid="dictation-engine"
				aria-label={`Dictation engine: ${current.label}`}
				aria-expanded={open && !disabled}
				disabled={disabled || saving}
				onClick={() => {
					popup.toggle();
					if (engine === undefined) void load().catch(() => {});
				}}
				className="min-w-20 max-w-[65%]"
			/>
		</Hint>
		{open && !disabled && <MenuShell
			anchorRef={triggerRef}
			testid="dictation-engine-menu"
			onClose={popup.onShellClose}
			preferredSide="down"
			menuClass="flex w-80 max-w-[calc(100vw-1rem)] flex-col gap-1 rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
		>
			{error && <div role="alert" className="px-1 text-destructive">{error}</div>}
			{options.map((choice) => {
				const missing = language !== undefined && choice.languages !== undefined && !choice.languages.includes(language)
					? languageLabel(language)
					: null;
				return <button
					key={choice.id}
					type="button"
					role="menuitemradio"
					aria-checked={choice.id === current.id}
					disabled={missing !== null || saving}
					data-testid={`dictation-engine-${choice.id}`}
					onClick={() => { void pick(choice); }}
					className="flex flex-col items-start gap-0.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 aria-[checked=true]:bg-accent"
				>
					<span className="text-card-foreground">{choice.label}</span>
					{missing && <span className="text-[11px] text-muted-foreground">Cannot transcribe {missing}</span>}
				</button>;
			})}
		</MenuShell>}
	</>;
}
