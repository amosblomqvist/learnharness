import { useEffect } from "react";
import { DEFAULT_THEME, type AppearanceSettings, type Theme } from "@/src/core";

/** The first-paint theme the server put in index.html (src/http/spa.ts):
 * the record's appearance delta and the resolved active theme. */
export interface Boot {
	appearance: AppearanceSettings | undefined;
	theme: Theme;
}

declare global {
	interface Window {
		__lhEarly?: Record<string, Promise<Response>>;
	}
}

/** The response index.html already requested for `url`, else a new uncached
 * fetch. Each early read goes to its first caller only, and only while fresh
 * (index.html drops them after 10 s); a failed one is fetched afresh. */
export function earlyFetch(url: string): Promise<Response> {
	const fresh = () => fetch(url, { cache: "no-store" });
	const early = window.__lhEarly?.[url];
	if (!early) return fresh();
	delete window.__lhEarly![url];
	return early.then((res) => (res.ok ? res : fresh()), fresh);
}

/** Start-up benchmark marker (scripts/bench-startup.mjs `rendered`): the
 * first commit showing the home's data, on either home view. */
export function useHomeDataMark(loaded: boolean): void {
	useEffect(() => {
		if (loaded && !performance.getEntriesByName("lh:home-data").length) performance.mark("lh:home-data");
	}, [loaded]);
}

export function readBoot(): Boot {
	try {
		const raw = document.getElementById("lh-boot")?.textContent;
		if (raw) {
			const parsed = JSON.parse(raw) as { appearance: AppearanceSettings | null; theme: Theme };
			return { appearance: parsed.appearance ?? undefined, theme: parsed.theme };
		}
	} catch {
		/* fall through to the default theme */
	}
	return { appearance: undefined, theme: DEFAULT_THEME };
}
