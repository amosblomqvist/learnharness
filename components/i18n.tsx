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

// The language the provider last rendered with. Helpers and lazy module
// labels read it through tr(); a component that shows such text must call
// useI18n() itself so it re-renders when the language changes.
let activeLanguage: UiLanguage = DEFAULT_UI_LANGUAGE;

/** Translate outside a component body (helpers, lazy module-level labels). */
export function tr(key: MessageKey, params?: TranslateParams): string {
	return translate(activeLanguage, key, params);
}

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
	// Set during render so children rendered in this pass (including SSR)
	// already see the new language through tr().
	activeLanguage = language;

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
