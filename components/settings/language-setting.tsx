"use client";

/**
 * LANGUAGE SETTING (i18n wave): the Settings → General row that switches
 * the UI language. The choice is a settings-record write through the
 * dialog's ONE write seam (PUT /api/settings/general); once acknowledged,
 * the page reloads so the server re-renders with the new locale — the
 * locale lives in data/settings.json and the layout reads it per request
 * (src/i18n/request.ts), never from client state.
 *
 * The menu follows the dictation/settings menu pattern (SettingsMenuTrigger
 * + MenuShell + the interaction-layer outside-pointer policy). Language
 * names are ENDOYMS — "English" and "Русский" read identically in every
 * interface language, so they come from the message catalogs verbatim.
 */

import { useEffect, useRef, useState } from "react";
import { APP_LOCALES, type AppLocale } from "@/src/core";
import { useT } from "@/components/i18n";
import { SettingsMenuTrigger, SettingsRow } from "./controls";
import { MenuShell } from "@/components/menu-shell";
import { useInteractionLayers } from "@/components/interaction-layers";

const LANGUAGE_LABEL_KEY: Record<AppLocale, string> = {
	en: "settings.language.english",
	ru: "settings.language.russian",
	ar: "settings.language.arabic",
	ko: "settings.language.korean",
};

export function LanguageSetting({
	value,
	disabled,
	onChange,
}: {
	value: AppLocale;
	disabled: boolean;
	/** Resolves true when the record write was acknowledged. The component
	 *  disables itself while the write is pending; the caller owns the
	 *  reload decision (the locale is server-read, so a reload is the
	 *  only way the new language reaches the rendered chrome). */
	onChange: (next: AppLocale) => Promise<boolean>;
}) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const [pending, setPending] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const interactions = useInteractionLayers();
	const inert = disabled || pending;
	useEffect(() => {
		if (inert) setOpen(false);
	}, [inert]);
	useEffect(() => {
		if (!open) return;
		const dismiss = (event: PointerEvent) => {
			const popup = interactions.getTopLayer();
			if (popup?.kind !== "popup" || popup.anchorRef?.current !== triggerRef.current || !interactions.isElementEligible(popup.rootRef.current)) return;
			const target = event.target;
			if (!(target instanceof Element)) return;
			if (!triggerRef.current?.contains(target) && !popup.rootRef.current?.contains(target)) setOpen(false);
		};
		document.addEventListener("pointerdown", dismiss);
		return () => document.removeEventListener("pointerdown", dismiss);
	}, [open, interactions]);
	return (
		<SettingsRow label={t("settings.language.label")} hint={t("settings.language.hint")} testid="setting-language">
			<SettingsMenuTrigger ref={triggerRef} value={t(LANGUAGE_LABEL_KEY[value])}
				aria-label={t("settings.language.label")} aria-expanded={open && !inert}
				data-testid="setting-language-menu" disabled={inert}
				className="min-w-20 max-w-[65%]" onClick={() => setOpen(v => !v)} />
			{open && !inert && (
				<MenuShell anchorRef={triggerRef} testid="setting-language-menu-popup" preferredSide="down"
					menuClass="flex w-40 max-w-[calc(100vw-1rem)] flex-col gap-0.5 rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
					onClose={reason => { setOpen(false); if (reason === "escape") triggerRef.current?.focus(); return "closed"; }}>
					{APP_LOCALES.map(locale => (
						<button type="button" key={locale} data-testid={`setting-language-${locale}`}
							className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-card-foreground ${value === locale ? "bg-muted/60" : ""}`}
							onClick={() => {
								setOpen(false);
								triggerRef.current?.focus();
								if (locale === value) return;
								setPending(true);
								void onChange(locale).finally(() => setPending(false));
							}}>
							<span>{t(LANGUAGE_LABEL_KEY[locale])}</span>
							{value === locale && <span aria-hidden>✓</span>}
						</button>
					))}
				</MenuShell>
			)}
		</SettingsRow>
	);
}
