"use client";

import type { AppLocale, LearningLanguage, UserSettings } from "@/src/core";
import { useI18n } from "@/components/i18n-provider";
import { SettingsGroup, SettingsRow, SettingsSegmentedControl } from "./controls.tsx";

export function LanguageSettings({
	locale: localeProp,
	learningLanguage: learningLanguageProp,
	onSaveGeneral,
}: {
	locale?: AppLocale;
	learningLanguage?: LearningLanguage;
	onSaveGeneral?: (patch: Partial<NonNullable<UserSettings["general"]>>) => void | Promise<void>;
} = {}) {
	const { locale: contextLocale, learningLanguage: contextLearningLanguage, setLocale, setLearningLanguage, t } = useI18n();
	const locale = localeProp ?? contextLocale;
	const learningLanguage = learningLanguageProp ?? contextLearningLanguage;
	const options = [
		{ value: "en" as const, label: t("settings.english") },
		{ value: "ru" as const, label: t("settings.russian") },
	];
	return (
		<SettingsGroup label={t("settings.language")} testid="group-language">
			<SettingsRow label={t("settings.language")} hint={t("settings.languageHint")} testid="row-interface-language">
				<SettingsSegmentedControl
					label={t("settings.language")}
					options={options}
					value={locale}
					testidPrefix="interface-language"
					onChange={next => {
						if (onSaveGeneral) void onSaveGeneral({ locale: next });
						else void setLocale(next);
					}}
				/>
			</SettingsRow>
			<SettingsRow label={t("settings.learningLanguage")} hint={t("settings.learningLanguageHint")} testid="row-learning-language">
				<SettingsSegmentedControl
					label={t("settings.learningLanguage")}
					options={options}
					value={learningLanguage}
					testidPrefix="learning-language"
					onChange={next => {
						if (onSaveGeneral) void onSaveGeneral({ learningLanguage: next });
						else void setLearningLanguage(next);
					}}
				/>
			</SettingsRow>
		</SettingsGroup>
	);
}
