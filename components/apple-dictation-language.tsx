"use client";

import { useEffect, useRef, useState } from "react";
import type { AppleSpeechLocale, AppleSpeechStatus } from "@/src/core";
import { MenuShell } from "@/components/menu-shell";
import { useInteractionLayers } from "@/components/interaction-layers";
import { Hint } from "@/components/ui/hint";
import { SettingsMenuTrigger, SettingsRow } from "@/components/settings/controls";
import { SearchMenuList } from "@/components/settings/search-menu-list";
import { useDictationActive } from "@/components/dictation-state";
import { saveAppleDictationLocale } from "@/components/local-dictation";

/** Settings → Dictation: the language for Apple's on-device recognizer.
 *  The list is whatever this Mac's macOS supports; picking a language whose
 *  model isn't installed has macOS download it (the status row shows it). */
export function AppleDictationLanguageSetting({ apple }: { apple: AppleSpeechStatus }) {
	const active = useDictationActive();
	return <SettingsRow label="Language" testid="row-dictation-language" dimmed={active}>
		<AppleDictationLanguagePicker apple={apple} disabled={active} />
	</SettingsRow>;
}

function AppleDictationLanguagePicker({ apple, disabled }: { apple: AppleSpeechStatus; disabled: boolean }) {
	const [open, setOpen] = useState(false);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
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
		if (disabled || saving) return;
		if (item.id === apple.locale) {
			setOpen(false);
			return;
		}
		setSaving(true);
		setError(null);
		try {
			await saveAppleDictationLocale(item.id);
			setOpen(false);
			if (interactions.isElementEligible(triggerRef.current) || interactions.isPopupOrigin(triggerRef.current)) triggerRef.current?.focus();
		} catch (e) {
			setError(e instanceof Error ? e.message : "Could not save dictation language. Try again.");
		} finally {
			setSaving(false);
		}
	};

	return <>
		<Hint label={error ?? `Dictation language: ${apple.label}`} side="top">
			<SettingsMenuTrigger
				ref={triggerRef}
				value={apple.label}
				data-testid="dictation-language"
				aria-label={`Dictation language: ${apple.label}`}
				aria-expanded={open && !disabled}
				disabled={disabled || saving}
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
				{error && <div role="alert" className="mb-1.5 text-destructive">{error}</div>}
				<SearchMenuList
					items={apple.locales}
					itemKey={(item) => item.id}
					searchTerms={(item) => [item.id, item.label]}
					isSelected={(item) => item.id === apple.locale}
					onPick={(item) => { void pick(item); }}
					disabled={saving}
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
	</>;
}
