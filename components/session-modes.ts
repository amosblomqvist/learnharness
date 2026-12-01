/**
 * The three ways to start a session from a composer: a lesson, a practice
 * session, or a memory intake. Shared by home and the draft page so their
 * mode switches, placeholders and creation bodies cannot drift apart.
 */
export const SESSION_MODES = ["teach", "practice", "intake"] as const;
export type SessionMode = (typeof SESSION_MODES)[number];

export const SESSION_MODE_LABEL: Record<SessionMode, string> = {
	teach: "Teach",
	practice: "Practice",
	intake: "Intake",
};

export const SESSION_MODE_PLACEHOLDER: Record<SessionMode, string> = {
	teach: "What do you want to learn?",
	practice: "What do you want to practice?",
	intake: "Tell me about yourself, and attach notes or course folders if you have them",
};

/** `?mode=` on the draft page; anything unrecognized is a lesson. */
export function sessionModeOf(value: unknown): SessionMode {
	return value === "practice" || value === "intake" ? value : "teach";
}
