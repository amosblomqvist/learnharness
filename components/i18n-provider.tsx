"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { isAppLocale, isLearningLanguage, type AppLocale, type LearningLanguage, type UserSettings } from "@/src/core";
import { DEFAULT_LOCALE, formatDate, formatNumber, plural, translate, type I18nKey } from "@/src/core";

type I18nContextValue = {
	locale: AppLocale;
	learningLanguage: LearningLanguage;
	t: (key: I18nKey, values?: Record<string, string | number>) => string;
	formatDate: (value: Date | number | string, options?: Intl.DateTimeFormatOptions) => string;
	formatNumber: (value: number, options?: Intl.NumberFormatOptions) => string;
	plural: (count: number, forms: { one: string; few?: string; many?: string; other: string }) => string;
	setLocale: (locale: AppLocale) => Promise<void>;
	setLearningLanguage: (language: LearningLanguage) => Promise<void>;
};

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
	const [locale, setLocaleState] = useState<AppLocale>(DEFAULT_LOCALE);
	const [learningLanguage, setLearningLanguageState] = useState<LearningLanguage>("en");
	const [general, setGeneral] = useState<UserSettings["general"]>({});

	useEffect(() => {
		let live = true;
		fetch("/api/settings", { cache: "no-store" })
			.then(response => response.ok ? response.json() : Promise.reject(new Error("settings")))
			.then((body: { settings?: UserSettings | null }) => {
				if (!live) return;
				const next = body.settings?.general ?? {};
				setGeneral(next);
				if (isAppLocale(next.locale)) setLocaleState(next.locale);
				if (isLearningLanguage(next.learningLanguage)) setLearningLanguageState(next.learningLanguage);
			})
			.catch(() => {});
		return () => { live = false; };
	}, []);

	useEffect(() => { document.documentElement.lang = locale; }, [locale]);

	const saveGeneral = useCallback(async (patch: UserSettings["general"]) => {
		const next = { ...general, ...patch };
		const response = await fetch("/api/settings/general", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(next) });
		if (!response.ok) throw new Error("Could not save language settings");
		const body = await response.json() as { settings?: UserSettings };
		const stored = body.settings?.general ?? next;
		setGeneral(stored);
		if (isAppLocale(stored.locale)) setLocaleState(stored.locale);
		if (isLearningLanguage(stored.learningLanguage)) setLearningLanguageState(stored.learningLanguage);
	}, [general]);

	const value = useMemo<I18nContextValue>(() => ({
		locale,
		learningLanguage,
		t: (key, values) => translate(locale, key, values),
		formatDate: (value, options) => formatDate(value, locale, options),
		formatNumber: (value, options) => formatNumber(value, locale, options),
		plural: (count, forms) => plural(locale, count, forms),
		setLocale: (next) => saveGeneral({ locale: next }),
		setLearningLanguage: (next) => saveGeneral({ learningLanguage: next }),
	}), [locale, learningLanguage, saveGeneral]);
	return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
	const value = useContext(I18nContext);
	if (!value) throw new Error("useI18n must be used inside I18nProvider");
	return value;
}
