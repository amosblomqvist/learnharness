"use client";

import { useI18n } from "@/components/i18n-provider";
import { SettingsGroup, SettingsRow, SettingsSegmentedControl } from "./controls.tsx";

export function LanguageSettings() {
	const { locale, learningLanguage, setLocale, setLearningLanguage, t } = useI18n();
	const options = [
		{ value: "en" as const, label: t("settings.english") },
		{ value: "ru" as const, label: t("settings.russian") },
	];
	return (
		<SettingsGroup label={t("settings.language")} testid="group-language">
			<SettingsRow label={t("settings.language")} hint={t("settings.languageHint")} testid="row-interface-language">
				<SettingsSegmentedControl label={t("settings.language")} options={options} value={locale} testidPrefix="interface-language" onChange={next => { void setLocale(next); }} />
			</SettingsRow>
			<SettingsRow label={t("settings.learningLanguage")} hint={t("settings.learningLanguageHint")} testid="row-learning-language">
				<SettingsSegmentedControl label={t("settings.learningLanguage")} options={options} value={learningLanguage} testidPrefix="learning-language" onChange={next => { void setLearningLanguage(next); }} />
			</SettingsRow>
		</SettingsGroup>
	);
}
