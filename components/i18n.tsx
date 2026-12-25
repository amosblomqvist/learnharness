"use client";

import { createContext, useContext, useMemo } from "react";
import { useRouter } from "next/navigation";
import { useSettingsSaved } from "@/components/settings-signal";
import {
	createAppFormatter,
	createAppTranslator,
	DEFAULT_LANGUAGE_ID,
	ENGLISH_MESSAGES,
	getAppLanguage,
	mergeMessages,
	type AppFormatter,
	type AppTranslator,
	type LanguageOption,
	type PartialMessages,
} from "@/src/core";

/** What the root layout hands the provider: the active language and its messages. */
export interface I18nProviderProps {
	languageId: string;
	messages: PartialMessages | null;
	languageOptions: LanguageOption[];
	children: React.ReactNode;
}

/** The active language's translator and formatter, with its id. */
export interface Translation {
	t: AppTranslator;
	format: AppFormatter;
	languageId: string;
}

interface I18nValue {
	translation: Translation;
	languageOptions: LanguageOption[];
}

const DEFAULT_LANGUAGE_LABEL = getAppLanguage(DEFAULT_LANGUAGE_ID).label;

const ENGLISH_OPTIONS: LanguageOption[] = [
	{ id: DEFAULT_LANGUAGE_ID, label: DEFAULT_LANGUAGE_LABEL, coverage: 1 },
];

const ENGLISH_VALUE: I18nValue = {
	translation: createTranslation(DEFAULT_LANGUAGE_ID, null),
	languageOptions: ENGLISH_OPTIONS,
};

const I18nContext = createContext<I18nValue>(ENGLISH_VALUE);

/** Supplies the active language's translator and formatter to everything below. */
export function I18nProvider(props: I18nProviderProps): React.ReactElement {
	const { languageId, messages, languageOptions, children } = props;
	const translation = useMemo(
		() => createTranslation(languageId, messages),
		[languageId, messages],
	);
	const value = useMemo(
		() => ({ translation, languageOptions }),
		[translation, languageOptions],
	);

	return (
		<I18nContext.Provider value={value}>
			<RefreshOnLanguageSaved />
			{children}
		</I18nContext.Provider>
	);
}

/** Returns the active translator, formatter and language; English without a provider. */
export function useT(): Translation {
	return useContext(I18nContext).translation;
}

/** Returns the languages the picker offers; English alone without a provider. */
export function useLanguageOptions(): LanguageOption[] {
	return useContext(I18nContext).languageOptions;
}

function RefreshOnLanguageSaved(): null {
	const router = useRouter();

	useSettingsSaved((section) => {
		if (section === "general") {
			router.refresh();
		}
	});

	return null;
}

function createTranslation(languageId: string, messages: PartialMessages | null): Translation {
	return {
		t: createAppTranslator({
			languageId,
			messages: mergeMessages(ENGLISH_MESSAGES, messages),
		}),
		format: createAppFormatter(languageId),
		languageId,
	};
}
