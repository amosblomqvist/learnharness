"use client";

import { useEffect, useRef, useState } from "react";
import type { AppleSpeechLocale } from "@/src/core";
import { MenuShell } from "@/components/menu-shell";
import { useInteractionLayers } from "@/components/interaction-layers";
import { Hint } from "@/components/ui/hint";
import { SettingsMenuTrigger, SettingsRow } from "@/components/settings/controls";
import { SearchMenuList } from "@/components/settings/search-menu-list";

/** Settings → Dictation, Apple Speech: the language list is whatever this
 *  Mac's recognizer supports. Picking one whose model isn't installed has
 *  macOS download it; the model row above shows the progress. */
export function AppleDictationLanguageSetting({ locale, label, locales, disabled, dimmed, onPick }: {
	locale: string;
	label: string;
	locales: readonly AppleSpeechLocale[];
	disabled: boolean;
	dimmed: boolean;
	/** Resolves false when the language could not be saved. */
	onPick: (locale: string) => Promise<boolean>;
}) {
	const [open, setOpen] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const interactions = useInteractionLayers();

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

	const pick = async (item: AppleSpeechLocale) => {
		if (disabled) return;
		if (item.id === locale) { setOpen(false); return; }
		if (await onPick(item.id)) {
			setOpen(false);
			if (interactions.isElementEligible(triggerRef.current) || interactions.isPopupOrigin(triggerRef.current)) triggerRef.current?.focus();
		}
	};

	return <SettingsRow label="Dictation language" testid="row-dictation-language" dimmed={dimmed}>
		<Hint label={`Dictation language: ${label}`} side="top">
			<SettingsMenuTrigger
				ref={triggerRef}
				value={label}
				data-testid="dictation-language"
				aria-label={`Dictation language: ${label}`}
				aria-expanded={open && !disabled}
				disabled={disabled}
				onClick={() => setOpen((value) => !value)}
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
				<SearchMenuList
					items={locales}
					itemKey={(item) => item.id}
					searchTerms={(item) => [item.id, item.label]}
					isSelected={(item) => item.id === locale}
					onPick={(item) => { void pick(item); }}
					disabled={disabled}
					searchTestid="dictation-language-search"
					listTestid="dictation-language-list"
					optionTestid={(item) => `dictation-language-${item.id}`}
					ariaLabel="Search dictation languages"
					placeholder="Search languages…"
					empty="No languages match."
					renderItem={(item) => <span className="flex w-full justify-between gap-2">
						<span className="text-card-foreground">{item.label}</span>
						{!item.installed && <span className="text-muted-foreground/70">Download</span>}
					</span>}
				/>
			</div>
		</MenuShell>}
	</SettingsRow>;
}
