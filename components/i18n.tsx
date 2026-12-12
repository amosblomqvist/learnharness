"use client";

import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useState,
} from "react";
import {
	DEFAULT_UI_LANGUAGE,
	translate,
	type MessageKey,
	type TranslateParams,
	type UiLanguage,
} from "@/src/core";

export type Translator = (key: MessageKey, params?: TranslateParams) => string;

interface I18nContextValue {
	language: UiLanguage;
	setLanguage: (next: UiLanguage) => void;
	t: Translator;
}

const defaultTranslate: Translator = (key, params) => translate(DEFAULT_UI_LANGUAGE, key, params);

const I18nContext = createContext<I18nContextValue>({
	language: DEFAULT_UI_LANGUAGE,
	setLanguage: () => {},
	t: defaultTranslate,
});

export function useI18n(): I18nContextValue {
	return useContext(I18nContext);
}

export function I18nProvider({
	children,
	initialLanguage = DEFAULT_UI_LANGUAGE,
}: {
	children: React.ReactNode;
	initialLanguage?: UiLanguage;
}) {
	const [language, setLanguageState] = useState<UiLanguage>(initialLanguage);

	useEffect(() => {
		setLanguageState(initialLanguage);
	}, [initialLanguage]);

	useEffect(() => {
		if (typeof document !== "undefined") {
			document.documentElement.lang = language;
		}
	}, [language]);

	const setLanguage = useCallback((next: UiLanguage) => {
		setLanguageState(next);
	}, []);

	const t = useCallback<Translator>(
		(key, params) => translate(language, key, params),
		[language],
	);

	const value = useMemo(
		() => ({ language, setLanguage, t }),
		[language, setLanguage, t],
	);

	return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}
