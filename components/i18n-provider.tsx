"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { isAppLocale, isLearningLanguage, type AppLocale, type LearningLanguage, type UserSettings } from "@/src/core";
import { DEFAULT_LOCALE, formatDate, formatNumber, plural, translate, type I18nKey } from "@/src/core";

type I18nContextValue = {
	locale: AppLocale;
	learningLanguage: LearningLanguage;
	general: UserSettings["general"];
	t: (key: I18nKey, values?: Record<string, string | number>) => string;
	formatDate: (value: Date | number | string, options?: Intl.DateTimeFormatOptions) => string;
	formatNumber: (value: number, options?: Intl.NumberFormatOptions) => string;
	plural: (count: number, forms: { one: string; few?: string; many?: string; other: string }) => string;
	setLocale: (locale: AppLocale) => Promise<void>;
	setLearningLanguage: (language: LearningLanguage) => Promise<void>;
	syncGeneral: (next: UserSettings["general"]) => void;
};

const defaultI18nContext: I18nContextValue = {
	locale: DEFAULT_LOCALE,
	learningLanguage: "en",
	general: {},
	t: (key, values) => translate(DEFAULT_LOCALE, key, values),
	formatDate: (value, options) => formatDate(value, DEFAULT_LOCALE, options),
	formatNumber: (value, options) => formatNumber(value, DEFAULT_LOCALE, options),
	plural: (count, forms) => plural(DEFAULT_LOCALE, count, forms),
	setLocale: async () => {},
	setLearningLanguage: async () => {},
	syncGeneral: () => {},
};

const I18nContext = createContext<I18nContextValue>(defaultI18nContext);

export function I18nProvider({ children }: { children: ReactNode }) {
	const [locale, setLocaleState] = useState<AppLocale>(DEFAULT_LOCALE);
	const [learningLanguage, setLearningLanguageState] = useState<LearningLanguage>("en");
	const [general, setGeneral] = useState<UserSettings["general"]>({});
	const generalRef = useRef<UserSettings["general"]>({});
	generalRef.current = general;

	const syncGeneral = useCallback((next: UserSettings["general"]) => {
		const normalized = next ?? {};
		generalRef.current = normalized;
		setGeneral(normalized);
		if (isAppLocale(normalized.locale)) setLocaleState(normalized.locale);
		if (isLearningLanguage(normalized.learningLanguage)) setLearningLanguageState(normalized.learningLanguage);
	}, []);

	useEffect(() => {
		let live = true;
		fetch("/api/settings", { cache: "no-store" })
			.then(response => response.ok ? response.json() : Promise.reject(new Error("settings")))
			.then((body: { settings?: UserSettings | null }) => {
				if (!live) return;
				syncGeneral(body.settings?.general ?? {});
			})
			.catch(() => {});
		return () => { live = false; };
	}, [syncGeneral]);

	useEffect(() => {
		document.documentElement.lang = locale;
		window.lh?.setLocale?.(locale);
	}, [locale]);

	const saveGeneral = useCallback(async (patch: UserSettings["general"]) => {
		const next = { ...generalRef.current, ...patch };
		const response = await fetch("/api/settings/general", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(next) });
		if (!response.ok) throw new Error("Could not save language settings");
		const body = await response.json() as { settings?: UserSettings };
		syncGeneral(body.settings?.general ?? next);
	}, [syncGeneral]);

	const value = useMemo<I18nContextValue>(() => ({
		locale,
		learningLanguage,
		general,
		t: (key, values) => translate(locale, key, values),
		formatDate: (value, options) => formatDate(value, locale, options),
		formatNumber: (value, options) => formatNumber(value, locale, options),
		plural: (count, forms) => plural(locale, count, forms),
		setLocale: (next) => saveGeneral({ locale: next }),
		setLearningLanguage: (next) => saveGeneral({ learningLanguage: next }),
		syncGeneral,
	}), [locale, learningLanguage, general, saveGeneral, syncGeneral]);
	return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
	return useContext(I18nContext);
}
