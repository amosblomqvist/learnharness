import {
	migrateSimulation,
	type BoardMode,
	type SimulationInput,
	type SimulationSnapshot,
	type SimulationResult,
} from "@/src/core";

export interface Lab {
	current?: SimulationSnapshot;
	history: SimulationSnapshot[];
	attempts: SimulationSnapshot[];
	pending?: SimulationInput;
	notice?: string;
}
export const emptyLab: Lab = { history: [], attempts: [] };
export type LabAction =
	| { type: "tutor"; input: SimulationInput }
	| { type: "set"; values: number[]; coalesce?: boolean }
	| { type: "mode"; mode: BoardMode }
	| { type: "run"; revision: string; result: SimulationResult }
	| { type: "error"; revision: string; message: string }
	| { type: "undo" | "accept" | "decline" | "hint" };

export function updateLab(lab: Lab, action: LabAction, revision: string): Lab {
	const { current, history, attempts, pending } = lab;
	const next = { ...lab, notice: undefined, pending: undefined };
	const stale = { ...next, notice: "The experiment changed. Ask the tutor for a fresh edit." };
	const checkpoint = current?.mode === "Test" ? [...attempts, current] : attempts;
	const record = current ? [...history.slice(-19), current] : [];
	switch (action.type) {
		case "decline":
			return next;
		case "accept":
		case "tutor": {
			const input = action.type === "tutor" ? action.input : pending;
			if (!input) return lab;
			if (input.action === "hint") {
				if (
					current?.mode === "Test" &&
					(input.revision === current.revision || history.some((h) => h.revision === input.revision))
				)
					return updateLab(lab, { type: "hint" }, revision);
				return lab;
			}
			if (!input.model) return lab;
			const edit = input.action === "edit";
			if (edit && (!current || input.revision !== current.revision)) return stale;
			if (current?.mode === "Test" && (edit || input.model.id === current.model.id)) return { ...next, notice: "Tutor edits are off during a test." };
			const { settings, resets } = migrateSimulation(current, input.model);
			if (
				action.type === "tutor" &&
				(input.action === "suggest" ||
					resets.length ||
					(current && (current.mode !== "Explain" || current.revision !== input.revision)))
			)
				return { ...next, pending: input };
			const mode = edit ? current!.mode : (input.mode ?? "Practice");
			return {
				...next,
				history: mode === current?.mode && mode !== "Test" ? record : [],
				attempts: checkpoint,
				current: { model: input.model, mode, values: settings, revision, recent: current?.recent ?? [] },
			};
		}
		case "mode":
		case "hint": {
			if (!current) return lab;
			const mode = action.type === "mode" ? action.mode : "Practice";
			if (mode === current.mode) return lab;
			return {
				...next,
				attempts: checkpoint,
				history: [],
				notice: current.mode === "Test" ? "Unaided attempt saved." : undefined,
				current: { ...current, revision, mode },
			};
		}
		case "set":
			if (!current) return lab;
			return {
				...next,
				history: action.coalesce ? history : record,
				current: { ...current, values: action.values, revision, error: undefined },
			};
		case "undo": {
			const previous = history.at(-1);
			if (!previous || !current) return lab;
			return { ...next, history: history.slice(0, -1), current: { ...previous, revision, recent: current.recent } };
		}
		case "error":
			if (!current || current.revision !== action.revision) return lab;
			return { ...lab, current: { ...current, error: action.message } };
		case "run":
			if (!current || current.revision !== action.revision) return lab;
			return {
				...next,
				current: { ...current, error: undefined, revision, recent: [...current.recent.slice(-4), action.result] },
			};
	}
}
