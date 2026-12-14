import {
	migrateExperience,
	validExperienceState,
	isExperienceSnapshot,
	isExperienceDelivery,
	type ExperienceDelivery,
	type ExperienceSnapshot,
	type BoardMode,
} from "@/src/core";

export interface Studio {
	current?: ExperienceSnapshot;
	pending?: ExperienceDelivery;
	history: ExperienceSnapshot[];
	attempts: ExperienceSnapshot[];
	notice?: string;
	// This stays constant while the learner interacts with one mounted document.
	instance: string;
}
export const emptyStudio: Studio = { history: [], attempts: [], instance: "" };
export function validStudio(s: Studio) {
	return (
		typeof s.instance === "string" &&
		(!s.current || isExperienceSnapshot(s.current)) &&
		(!s.pending || isExperienceDelivery(s.pending)) &&
		s.history.every(isExperienceSnapshot) &&
		s.attempts.every(isExperienceSnapshot)
	);
}
export type StudioAction =
	| { type: "receive"; input: ExperienceDelivery }
	| { type: "save" | "error"; instance: string; value: string }
	| { type: "mode"; mode: BoardMode }
	| { type: "accept" | "decline" | "undo" | "hint" };

export function updateStudio(s: Studio, a: StudioAction, revision: string): Studio {
	const { current, history, attempts } = s;
	const next = { ...s, pending: undefined, notice: undefined };
	const record = current ? [...history.slice(-14), current] : [];
	const preserved = current?.mode === "Test" ? [...attempts, current] : attempts;
	const stale = { ...next, notice: "The exercise changed. Ask the tutor for a fresh edit." };
	switch (a.type) {
		case "decline":
			return next;
		case "mode":
		case "hint": {
			const mode = a.type === "mode" ? a.mode : "Practice";
			if (!current || mode === current.mode) return s;
			return {
				...next,
				current: { ...current, revision, mode },
				history: [],
				attempts: preserved,
				instance: revision,
				notice: current.mode === "Test" ? "Unaided attempt saved." : undefined,
			};
		}
		case "undo": {
			const previous = history.at(-1);
			return previous
				? { ...next, current: { ...previous, revision }, instance: revision, history: history.slice(0, -1) }
				: s;
		}
		case "error":
		case "save": {
			if (!current || s.instance !== a.instance || s.pending) return s;
			if (a.type === "error") return { ...s, current: { ...current, error: a.value.slice(0, 300) } };
			if (!validExperienceState(a.value) || a.value === current.state) return s;
			return { ...next, history: record, current: { ...current, state: a.value, revision, error: undefined } };
		}
		case "accept":
		case "receive": {
			const input = a.type === "receive" ? a.input : s.pending;
			if (!input) return s;
			if (input.action === "hint") {
				if (
					current?.mode === "Test" &&
					(current.revision === input.revision || history.some((h) => h.revision === input.revision))
				)
					return updateStudio(s, { type: "hint" }, revision);
				return s;
			}
			const definition = input.definition;
			if (!definition) return s;
			const edit = input.action === "edit";
			if (edit && (!current || input.revision !== current.revision)) return stale;
			if (current?.mode === "Test" && (edit || current.definition.id === definition.id))
				return { ...next, notice: "Tutor edits are off during a test." };
			const { state, resets } = migrateExperience(current, definition);
			if (
				a.type === "receive" &&
				(input.action === "suggest" ||
					resets.length ||
					(current && (current.mode !== "Explain" || current.revision !== input.revision)))
			)
				return { ...next, pending: input };
			const mode = edit ? current!.mode : (input.mode ?? "Practice");
			return {
				...next,
				current: { definition, state, mode, revision },
				instance: revision,
				history: mode === current?.mode && mode !== "Test" ? record : [],
				attempts: preserved,
			};
		}
	}
}
