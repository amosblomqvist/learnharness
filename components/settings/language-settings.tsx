"use client";

import { useLanguageOptions, useT } from "@/components/i18n";
import {
	isAppLanguageSetting,
	SYSTEM_COVERAGE_THRESHOLD,
	SYSTEM_LANGUAGE,
	type AppLanguageSetting,
	type LanguageOption,
} from "@/src/core";
import { SettingsRow, ThinSelect } from "./controls.tsx";

export interface LanguageSettingsProps {
	language: AppLanguageSetting;
	onLanguageChange: (next: AppLanguageSetting) => void;
}

/** The app-language picker: System, then every shipped language by its own name. */
export function LanguageSettings(props: LanguageSettingsProps): React.ReactElement {
	const { language, onLanguageChange } = props;
	const { t } = useT();
	const languageOptions = useLanguageOptions();

	function getOptionLabel(option: LanguageOption): string {
		if (option.coverage >= SYSTEM_COVERAGE_THRESHOLD) return option.label;

		return t("settings.language.partial", {
			label: option.label,
			percent: Math.floor(option.coverage * 100),
		});
	}

	function handleChange(next: string): void {
		if (isAppLanguageSetting(next)) onLanguageChange(next);
	}

	const selectOptions = [
		{ value: SYSTEM_LANGUAGE, label: t("settings.language.system") },
		...languageOptions.map((option) => ({ value: option.id, label: getOptionLabel(option) })),
	];

	return (
		<SettingsRow label={t("settings.language.label")} testid="row-language">
			<ThinSelect
				value={language}
				options={selectOptions}
				onChange={handleChange}
				ariaLabel={t("settings.language.label")}
				testid="select-language"
			/>
		</SettingsRow>
	);
}
