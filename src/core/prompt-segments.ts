// Path grammar: "system-prompt.md", "shared/<fragment>" (composed by both prober
// and teacher), "<agent>/<fragment>". POSIX-relative, no traversal, no nesting.

// Nothing else loads.
export const FRAGMENT_RE = /^\d+-[\w.-]+\.md$/;

// Practice composes only its own directory: no shared base or fragments.
export type PromptAgent = "prober" | "teacher" | "practice";

export interface PromptSegmentInfo {
	/** Mirrors the source layout; the base and shared/ fragments use the same path for every agent. */
	path: string;
	sourceText: string;
	/** Null when no override file exists on disk. */
	overrideText: string | null;
	/** The settings switch and the file are both present. */
	enabled: boolean;
	shared: boolean;
}

// Routes also check membership in the current source segment list.
export function isValidSegmentPath(segmentPath: string): boolean {
	if (segmentPath === "system-prompt.md") return true;
	const m = /^(prober|teacher|practice|shared)\/([\w.-]+\.md)$/.exec(segmentPath);
	if (!m || m[2] === undefined) return false;
	return FRAGMENT_RE.test(m[2]);
}
