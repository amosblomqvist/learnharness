/**
 * Shared presentation logic for concluded practice problems (pure, browser-safe).
 * Consumed by both ConcludeCard (UI) and session-markdown.ts (export) so outcome
 * severity, rung captions, and dirty-field handling stay single-sourced.
 */

const PRACTICE_RUNG_LABEL = {
	R0: "attention redirect",
	R1: "pattern re-description",
	R2: "candidate class",
	R3: "proposition named",
	R4: "move outlined",
	R5: "worked step",
} as const;

export type PracticeRung = keyof typeof PRACTICE_RUNG_LABEL;
export type PracticeMissClass = "cue" | "discrimination" | "execution" | "careless" | "structural";

export interface PracticeConcludeInput {
	outcome?: unknown;
	rung?: unknown;
	missClass?: unknown;
	retest?: unknown;
}

export interface PracticeConcludePresentation {
	outcome: string;
	dismissed: boolean;
	badgeLabel: string | null;
	badgeColor: string | undefined;
	rung: PracticeRung | null;
	rungLabel: string | null;
	missClass: PracticeMissClass | null;
	structural: boolean;
	retest: boolean;
}

const VALID_MISS_CLASSES: ReadonlySet<string> = new Set<PracticeMissClass>([
	"cue",
	"discrimination",
	"execution",
	"careless",
	"structural",
]);

function normalizeRung(raw: unknown): PracticeRung | null {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	return Object.prototype.hasOwnProperty.call(PRACTICE_RUNG_LABEL, trimmed) ? (trimmed as PracticeRung) : null;
}

function normalizeMissClass(raw: unknown): PracticeMissClass | null {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	return VALID_MISS_CLASSES.has(trimmed) ? (trimmed as PracticeMissClass) : null;
}

/** Human-readable rung text for detail surfaces (e.g. "R3 (proposition named)"). */
export function formatPracticeRung(raw: unknown): string {
	if (typeof raw !== "string") return "none";
	const trimmed = raw.trim();
	if (trimmed === "") return "none";
	if (Object.prototype.hasOwnProperty.call(PRACTICE_RUNG_LABEL, trimmed)) {
		return `${trimmed} (${PRACTICE_RUNG_LABEL[trimmed as PracticeRung]})`;
	}
	return trimmed;
}

/** Classify a practice conclude record into its shared badge label, color, and sanitized metadata. */
export function presentPracticeConclude(input: PracticeConcludeInput | null | undefined): PracticeConcludePresentation {
	const outcome = typeof input?.outcome === "string" ? input.outcome.trim() : "";
	const empty = (dismissed: boolean): PracticeConcludePresentation => ({
		outcome,
		dismissed,
		badgeLabel: null,
		badgeColor: undefined,
		rung: null,
		rungLabel: null,
		missClass: null,
		structural: false,
		retest: false,
	});

	if (outcome === "dismissed") return empty(true);
	if (outcome !== "solved" && outcome !== "solvedWithHints" && outcome !== "movedOn" && outcome !== "surrendered") {
		return empty(false);
	}

	const rung = normalizeRung(input?.rung);
	const rungLabel = rung ? PRACTICE_RUNG_LABEL[rung] : null;
	const missClass = normalizeMissClass(input?.missClass);
	const structural = missClass === "structural";
	const retest = input?.retest === true;

	let badgeLabel: string;
	let badgeColor: string | undefined;

	if (outcome === "surrendered") {
		badgeLabel = "Surrendered";
		badgeColor = "var(--lh-error)";
	} else if (outcome === "movedOn") {
		badgeLabel = "Moved on";
		badgeColor = undefined;
	} else {
		const heavyRung = rung === "R3" || rung === "R4" || rung === "R5";
		const midRung = rung === "R1" || rung === "R2";
		const substantiveMiss = missClass === "cue" || missClass === "discrimination" || missClass === "execution";
		if (heavyRung) {
			badgeLabel = "Guided through";
			badgeColor = "var(--lh-error)";
		} else if (structural) {
			badgeLabel = outcome === "solvedWithHints" || midRung ? "Solved with hints" : "Solved";
			badgeColor = "var(--lh-error)";
		} else if (outcome === "solvedWithHints" || midRung) {
			badgeLabel = "Solved with hints";
			badgeColor = "var(--lh-warning)";
		} else if (substantiveMiss || retest) {
			badgeLabel = "Solved";
			badgeColor = "var(--lh-warning)";
		} else {
			badgeLabel = "Solved";
			badgeColor = "var(--lh-success)";
		}
	}

	return { outcome, dismissed: false, badgeLabel, badgeColor, rung, rungLabel, missClass, structural, retest };
}
