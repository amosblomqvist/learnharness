"use client";

import { useSyncExternalStore } from "react";
import { chinese } from "./zh-CN.ts";

export const languages = [
	{ value: "en", label: "English", translate: (text: string) => text },
	{ value: "zh-CN", label: "简体中文", translate: (text: string) => chinese[text] ?? text },
] as const;

export type Language = typeof languages[number]["value"];

function resolveLanguage(value: string | null) {
	return languages.find(language => language.value === value) ?? languages[0];
}

const key = "learnharness.language";
const listeners = new Set<() => void>();
let current: Language = "en";

function publish(language: Language) {
	current = language;
	document.documentElement.lang = language;
	for (const notify of listeners) notify();
}

function sync(event: StorageEvent) {
	if (event.key === key || event.key === null) publish(resolveLanguage(event.newValue).value);
}

function subscribe(notify: () => void) {
	if (!listeners.size) {
		window.addEventListener("storage", sync);
		try {
			current = resolveLanguage(localStorage.getItem(key)).value;
		} catch { /* Storage may be disabled. */ }
		document.documentElement.lang = current;
	}
	listeners.add(notify);
	return () => {
		listeners.delete(notify);
		if (!listeners.size) window.removeEventListener("storage", sync);
	};
}

export function setLanguage(language: Language) {
	try { localStorage.setItem(key, language); } catch { /* Keep the in-memory choice. */ }
	publish(language);
}

export function useLanguage() {
	return useSyncExternalStore(subscribe, () => current, (): Language => "en");
}

export function useTranslate() {
	return resolveLanguage(useLanguage()).translate;
}
