"use client";
// Appearance is applied as CSS variables on <html>, so changes take effect without re-rendering.

import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useInsertionEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	DISCLOSURE_KINDS,
	FACTORY_SETTINGS,
	resolveExpandByDefault,
	type AppearanceSettings,
} from "@/src/core";
import { applyExpandByDefault } from "@/components/disclosure-store";

/** The resolved, fully-concrete appearance view (delta + factory merged). */
export function resolveAppearance(delta: AppearanceSettings | undefined) {
	const f = FACTORY_SETTINGS.appearance;
	return {
		fontFamily: delta?.fontFamily ?? f.fontFamily,
		proseFontSize: delta?.proseFontSize ?? f.proseFontSize,
		codeLigatures: delta?.codeLigatures ?? f.codeLigatures,
		sessionNameSerif: delta?.sessionNameSerif ?? f.sessionNameSerif,
		compactSessionList: delta?.compactSessionList ?? f.compactSessionList,
		transcriptMaxWidth: delta?.transcriptMaxWidth ?? f.transcriptMaxWidth,
		adaptiveQuestions: delta?.adaptiveQuestions ?? f.adaptiveQuestions,
		mdRendering: {
			headingWeight: delta?.mdRendering?.headingWeight ?? f.mdRendering.headingWeight,
		},
		expandByDefault: resolveExpandByDefault(delta?.expandByDefault),
	};
}

/** Fonts bundled via next/font (app/layout.tsx): family → CSS variable. They work
 *  without being installed; an installed copy wins by name. */
const BUNDLED_READING_FONTS: Readonly<Record<string, string>> = {
	"DM Mono": "var(--font-dmmono)",
};

/** Absent entries leave the stylesheet value in place. */
export function appearanceVars(a: ReturnType<typeof resolveAppearance>): Record<string, string> {
	const vars: Record<string, string> = {};
	if (a.fontFamily !== null) {
		const bundled = BUNDLED_READING_FONTS[a.fontFamily];
		vars["--font-prose"] = `"${a.fontFamily}", ${bundled ? `${bundled}, ` : ""}"CMU Concrete", KaTeX_Main, Georgia, serif`;
	}
	// Prose, inputs and session titles all read this one variable.
	vars["--lh-prose-size"] = `${a.proseFontSize}px`;
	// Code surfaces opt in to this token; never change prose or UI shaping.
	// "normal" permits the font's behavior rather than forcing glyph joining.
	vars["--lh-code-ligatures"] = a.codeLigatures ? "normal" : "none";
	// Swaps the title font to the prose family via the .font-title utility.
	if (!a.sessionNameSerif) vars["--font-title"] = "var(--font-prose)";
	// rem. Absent means full width (the stylesheet's `none`).
	if (a.transcriptMaxWidth !== null) vars["--lh-transcript-max"] = `${a.transcriptMaxWidth}rem`;
	vars["--lh-heading-weight"] = String(a.mdRendering.headingWeight);
	return vars;
}

/** Names to removeProperty so the stylesheet value returns. */
export function staleVarNames(
	prevNames: readonly string[],
	nextVars: Record<string, string>,
): string[] {
	return prevNames.filter((n) => !(n in nextVars));
}

interface AppearanceContextValue {
	appearance: ReturnType<typeof resolveAppearance>;
	/** The raw record delta a section write composes onto. */
	delta: AppearanceSettings | undefined;
	onAppearanceChange: (delta: AppearanceSettings | undefined) => void;
}

const AppearanceContext = createContext<AppearanceContextValue>({
	appearance: resolveAppearance(undefined),
	delta: undefined,
	onAppearanceChange: () => {},
});

export function useAppearance() {
	return useContext(AppearanceContext);
}

export function AppearanceProvider({
	children,
	initialAppearance,
}: {
	children: React.ReactNode;
	initialAppearance: AppearanceSettings | undefined;
}) {
	const [delta, setDelta] = useState<AppearanceSettings | undefined>(initialAppearance);
	const appliedRef = useRef<string>("");
	const appearance = useMemo(() => resolveAppearance(delta), [delta]);

	const vars = useMemo(() => appearanceVars(appearance), [appearance]);
	const key = useMemo(() => JSON.stringify(vars), [vars]);
	// A later write that omits a var must clear the previously set inline value,
	// or the stale one wins. An insertion effect runs before every layout effect of
	// the commit, so descendants measuring text already see the new font and sizes.
	const appliedNamesRef = useRef<Set<string>>(new Set());
	useInsertionEffect(() => {
		if (appliedRef.current === key) return;
		appliedRef.current = key;
		const root = document.documentElement;
		for (const name of staleVarNames([...appliedNamesRef.current], vars)) {
			root.style.removeProperty(name);
			appliedNamesRef.current.delete(name);
		}
		for (const [name, value] of Object.entries(vars)) {
			root.style.setProperty(name, value);
			appliedNamesRef.current.add(name);
		}
	}, [key, vars]);

	// A changed Start expanded switch becomes the state of every block of
	// its kind, replacing any keyboard toggle of that kind.
	const expandByDefault = appearance.expandByDefault;
	const appliedExpandRef = useRef(expandByDefault);
	useEffect(() => {
		for (const kind of DISCLOSURE_KINDS) {
			if (expandByDefault[kind] !== appliedExpandRef.current[kind]) applyExpandByDefault(kind, expandByDefault[kind]);
		}
		appliedExpandRef.current = expandByDefault;
	}, [expandByDefault]);

	const onAppearanceChange = useCallback((next: AppearanceSettings | undefined) => {
		// No startup settings GET can race this save: the layout seeds the record
		// synchronously into the provider's initial state.
		setDelta(next);
	}, []);

	const value = useMemo(
		() => ({ appearance, delta, onAppearanceChange }),
		[appearance, delta, onAppearanceChange],
	);
	return <AppearanceContext.Provider value={value}>{children}</AppearanceContext.Provider>;
}
