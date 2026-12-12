"use client";

import { useState } from "react";
import { getUiLanguageInfo, UI_LANGUAGES, type UiLanguage } from "@/src/core";
import { MenuShell } from "@/components/menu-shell";
import { useI18n } from "@/components/i18n";
import { SettingsMenuTrigger, SettingsRow, Toggle } from "./controls.tsx";

export function LanguageSettings({
	language,
	matchAgentLanguage,
	onLanguageChange,
	onMatchAgentLanguageChange,
}: {
	language: UiLanguage;
	matchAgentLanguage: boolean;
	onLanguageChange: (language: UiLanguage) => void;
	onMatchAgentLanguageChange: (enabled: boolean) => void;
}) {
	const { t } = useI18n();
	const [menuOpen, setMenuOpen] = useState(false);
	const active = getUiLanguageInfo(language);

	return (
		<>
			<SettingsRow
				label={t("settings.general.language")}
				hint={t("settings.general.languageHint")}
				testid="row-language"
			>
				<div className="relative">
					<SettingsMenuTrigger
						value={active.nativeLabel}
						aria-label={t("settings.general.languageAria")}
						aria-expanded={menuOpen}
						data-testid="language-trigger"
						className="w-40 text-left"
						onClick={() => setMenuOpen((open) => !open)}
					/>
					{menuOpen && (
						<MenuShell
							anchorTestid="language-trigger"
							testid="language-menu"
							onClose={() => {
								setMenuOpen(false);
								return "closed";
							}}
							preferredSide="down"
							align="right"
							menuClass="flex w-44 flex-col gap-0.5 rounded-xl border border-border bg-card p-1.5 text-xs shadow-xl"
						>
							{UI_LANGUAGES.map((lang) => {
								const selected = lang.code === language;
								return (
									<button
										key={lang.code}
										type="button"
										role="menuitemradio"
										aria-checked={selected}
										data-testid={`language-option-${lang.code}`}
										onClick={() => {
											setMenuOpen(false);
											if (lang.code !== language) onLanguageChange(lang.code);
										}}
										className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left font-ui text-xs transition-colors ${
											selected
												? "bg-accent text-foreground"
												: "text-muted-foreground hover:bg-accent/70 hover:text-foreground"
										}`}
									>
										<span>{lang.nativeLabel}</span>
										{lang.nativeLabel !== lang.englishName && (
											<span className="text-[11px] text-muted-foreground/70">{lang.englishName}</span>
										)}
									</button>
								);
							})}
						</MenuShell>
					)}
				</div>
			</SettingsRow>
			<SettingsRow
				label={t("settings.general.matchAgentLanguage")}
				hint={t("settings.general.matchAgentLanguageHint")}
				testid="row-match-agent-language"
			>
				<Toggle
					checked={matchAgentLanguage}
					label={t("settings.general.matchAgentLanguageAria")}
					testid="toggle-match-agent-language"
					onChange={onMatchAgentLanguageChange}
				/>
			</SettingsRow>
		</>
	);
}
