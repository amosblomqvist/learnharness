"use client";

import { useEffect, useRef, useState } from "react";
import {
	BATCH_DICTATION_LANGUAGES, DICTATION_LANGUAGES, FACTORY_SETTINGS, MIMO_DICTATION_LANGUAGES,
	batchDictationLanguageHint, isMiMoDictationLanguage, type DictationLanguage,
} from "@/src/core";
import { MenuShell } from "@/components/menu-shell";
import { useInteractionLayers } from "@/components/interaction-layers";
import { Hint } from "@/components/ui/hint";
import { SettingsMenuTrigger, SettingsRow } from "@/components/settings/controls";
import { DictationChoiceMenu } from "@/components/settings/dictation-settings";
import { SearchMenuList } from "@/components/settings/search-menu-list";
import { useDictationActive } from "@/components/dictation-state";
import { useDictationLanguage } from "@/components/dictation-preference";

type LanguagePreference = ReturnType<typeof useDictationLanguage>;

export function DictationLanguageSetting() {
	const preference = useDictationLanguage();
	const active = useDictationActive();
	const engine = preference.selectedEngine;
	const batch = engine === "openai" || engine === "groq" || engine === "custom";
	return <SettingsRow label={batch ? "Language hint" : "Dictation language"} testid="row-dictation-language" dimmed={active}
		hint={batch ? engine === "custom" ? "Base language only; support depends on your server." : "Base language only; no regional or script selection." : undefined}>
		{engine === "deepseek" ? <span className="text-xs text-muted-foreground">Automatic</span>
			: engine === "mimo" ? <DictationChoiceMenu label="MiMo dictation language" choices={MIMO_DICTATION_LANGUAGES}
				selected={preference.section?.mimoLanguage ?? FACTORY_SETTINGS.dictation.mimoLanguage}
				placeholder="Choose a language" testid="dictation-language" disabled={active || preference.saving} onPick={value => {
					if (isMiMoDictationLanguage(value)) void preference.savePatch({ mimoLanguage: value });
				}} />
			: <DictationLanguagePicker preference={preference} disabled={active} batch={batch} />}
	</SettingsRow>;
}

function DictationLanguagePicker({ preference, disabled, batch }: {
	preference: LanguagePreference;
	disabled: boolean;
	batch: boolean;
}) {
	const { language, saving, error, load, save } = preference;
	const [open, setOpen] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const interactions = useInteractionLayers();
	const options = batch ? BATCH_DICTATION_LANGUAGES : DICTATION_LANGUAGES;
	// Display what this engine receives, not an unsupported locale alias.
	// The original saved preference survives unless the learner picks a value.
	const selected = batch && language !== undefined ? batchDictationLanguageHint(language) ?? "multi" : language;
	const label = options.find((item) => item.code === selected)?.label ?? "—";
	const controlLabel = batch ? "Dictation language hint" : "Dictation language";

	useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
	useEffect(() => {
		if (!open) return;
		const onPointerDown = (event: PointerEvent) => {
			const popup = interactions.getTopLayer();
			if (popup?.kind !== "popup" || popup.anchorRef?.current !== triggerRef.current || !interactions.isElementEligible(popup.rootRef.current)) return;
			const target = event.target as Element;
			if (target instanceof Element && target.closest('[data-testid="dictation-language-menu"]')) return;
			if (!triggerRef.current?.contains(target)) setOpen(false);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [open, interactions]);
	const pick = async (code: DictationLanguage) => {
		if (disabled || saving || language === undefined) return;
		if (await save(code)) {
			setOpen(false);
			if (interactions.isElementEligible(triggerRef.current) || interactions.isPopupOrigin(triggerRef.current)) triggerRef.current?.focus();
		}
	};

	return <>
		<Hint label={error ?? `${controlLabel}: ${label}`} side="top">
			<SettingsMenuTrigger
				ref={triggerRef}
				value={label}
				data-testid="dictation-language"
				aria-label={`${controlLabel}: ${label}`}
				aria-expanded={open && !disabled}
				disabled={disabled || saving}
				onClick={() => {
					setOpen((value) => !value);
					if (language === undefined) void load().catch(() => {});
				}}
				className="min-w-20 max-w-[65%]"
			/>
		</Hint>
		{open && !disabled && <MenuShell
			anchorRef={triggerRef}
			testid="dictation-language-menu"
			onClose={(reason) => { setOpen(false); if (reason === "escape") triggerRef.current?.focus(); return "closed"; }}
			preferredSide="down"
			menuClass="flex w-72 max-w-[calc(100vw-1rem)] flex-col rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
		>
			<div onKeyDown={(event) => {
				if (event.key === "Enter") {
					// Empty search results must not submit the composer, but a
					// focused option button still needs Enter's native click.
					if (event.target instanceof HTMLInputElement) event.preventDefault();
					event.stopPropagation();
				}
			}}>
				{error && <div role="alert" className="mb-1.5 text-destructive">{error}</div>}
				<SearchMenuList
					items={options}
					itemKey={(item) => item.code}
					searchTerms={(item) => [item.code, item.label]}
					isSelected={(item) => item.code === selected}
					onPick={(item) => { void pick(item.code); }}
					disabled={saving || language === undefined}
					searchTestid="dictation-language-search"
					listTestid="dictation-language-list"
					optionTestid={(item) => `dictation-language-${item.code}`}
					ariaLabel="Search dictation languages"
					placeholder="Search languages…"
					empty="No languages match."
					renderItem={(item) => <span className="text-card-foreground">{item.label}</span>}
				/>
			</div>
		</MenuShell>}
	</>;
}
