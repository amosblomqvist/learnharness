import type { PracticeKind, PracticeTopic } from "@/src/core";

/** The handoff from wherever practice was started (home, the graph, the
 *  palette, results) to the create form: what to fill in. sessionStorage,
 *  so a long claim list never rides the URL. */

export type PracticeSeed = { kind?: PracticeKind; topics: PracticeTopic[]; from?: string };

const KEY = "jlt:practice-seed";

export function seedPractice(seed: PracticeSeed): void {
	try { window.sessionStorage.setItem(KEY, JSON.stringify(seed)); } catch { /* the form opens empty */ }
}

/** Read once: the seed is removed so a reload starts clean. */
export function takePracticeSeed(): PracticeSeed | null {
	try {
		const raw = window.sessionStorage.getItem(KEY);
		window.sessionStorage.removeItem(KEY);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as PracticeSeed;
		if (!Array.isArray(parsed.topics)) return null;
		return {
			kind: parsed.kind === "exam" ? "exam" : parsed.kind === "quiz" ? "quiz" : undefined,
			topics: parsed.topics.filter((t) => t && typeof t.label === "string" && Array.isArray(t.claimIds)).map((t) => ({ label: t.label, claimIds: t.claimIds.filter((c) => typeof c === "string") })),
			...(typeof parsed.from === "string" ? { from: parsed.from } : {}),
		};
	} catch {
		return null;
	}
}
