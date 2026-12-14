import { emptyStudio, updateStudio, validStudio, type Studio, type StudioAction } from "./experience-state";
import { isExperienceDelivery } from "@/src/core";
import { emptyLab, updateLab, type Lab, type LabAction } from "./simulation-state";
import { isSimulationInput, isSimulationSnapshot, type ExerciseSnapshot } from "@/src/core";
import { useEffect, useLayoutEffect, useReducer, useState } from "react";
import {
	isBoardInput,
	isBoardSnapshot,
	validGraph,
	type BoardGraph,
	type BoardInput,
	type BoardMode,
	type BoardScenario,
	type BoardSnapshot,
	type LhMessage,
} from "@/src/core";

export interface Workspace {
	current?: BoardSnapshot;
	lab?: Lab;
	studio?: Studio;
	custom?: boolean;
	simulating?: boolean;
	attempts: BoardSnapshot[];
	history: BoardSnapshot[];
	proposal?: BoardInput;
	seen?: string;
	open: boolean;
	width: number;
	notice?: string;
}

export type BoardEvent =
	| { type: "lab"; action: LabAction; id?: string }
	| { type: "surface"; simulation: boolean; custom?: boolean }
	| { type: "studio"; action: StudioAction; id?: string }
	| { type: "start"; scenario: BoardScenario; mode: BoardMode }
	| { type: "change"; graph: BoardGraph; coalesce?: boolean }
	| { type: "mode"; mode: BoardMode }
	| { type: "receive"; input: BoardInput; id: string }
	| { type: "toggle" | "hint" | "undo" | "decline" | "accept" }
	| { type: "resize"; width: number };

export const emptyWorkspace: Workspace = { attempts: [], history: [], open: false, width: 520 };

function preserveTest(state: Workspace) {
	const { current } = state;
	return current?.mode === "Test" ? [...state.attempts, current] : state.attempts;
}

export function updateBoard(state: Workspace, event: BoardEvent, revision: string): Workspace {
	const { current, history, proposal } = state;
	const stale = { ...state, proposal: undefined, notice: "The board changed. Ask the tutor for a fresh edit." };
	switch (event.type) {
		case "surface":
			return { ...state, simulating: event.simulation, custom: event.custom, notice: undefined };
		case "studio": {
			if (event.id && state.seen === event.id) return state;
			const studio = updateStudio(state.studio ?? emptyStudio, event.action, revision);
			const offer = event.action.type === "receive" && event.action.input.action === "suggest";
			const activate = (!!event.id && !offer) || event.action.type === "accept";
			return {
				...state,
				studio,
				seen: event.id ?? state.seen,
				notice: undefined,
				open: activate || state.open,
				simulating: activate ? false : state.simulating,
				custom: (activate || state.custom) && !!(studio.current || studio.pending),
			};
		}
		case "lab": {
			if (event.id && state.seen === event.id) return state;
			const lab = updateLab(state.lab ?? emptyLab, event.action, revision);
			const offer = event.action.type === "tutor" && event.action.input.action === "suggest";
			const activate = (!!event.id && !offer) || event.action.type === "accept";
			return {
				...state,
				lab,
				seen: event.id ?? state.seen,
				proposal: undefined,
				notice: undefined,
				open: activate || state.open,
				custom: activate ? false : state.custom,
				simulating: (activate || state.simulating) && !!(lab.current || lab.pending),
			};
		}
		case "toggle":
			return { ...state, open: !state.open };
		case "resize":
			return { ...state, width: event.width };
		case "start":
			return {
				...state,
				open: true,
				simulating: false,
				custom: false,
				history: [],
				attempts: preserveTest(state),
				proposal: undefined,
				notice: undefined,
				current: { scenario: event.scenario, mode: event.mode, revision },
			};
		case "hint":
		case "mode": {
			if (!current || (event.type === "hint" && current.mode !== "Test")) return state;
			const mode = event.type === "mode" ? event.mode : "Practice";
			if (mode === current.mode) return state;
			return {
				...state,
				history: [],
				attempts: preserveTest(state),
				proposal: undefined,
				notice: current.mode === "Test" ? "Unaided attempt saved." : undefined,
				current: { ...current, revision, mode },
			};
		}
		case "change":
			if (!current || !validGraph(current.scenario, event.graph)) return stale;
			return {
				...state,
				history: event.coalesce ? history : [...history.slice(-39), current],
				proposal: undefined,
				notice: proposal?.action === "edit" ? stale.notice : undefined,
				current: { ...current, revision, scenario: { ...current.scenario, graph: event.graph } },
			};
		case "undo": {
			const previous = history.at(-1);
			if (!previous) return state;
			return {
				...state,
				history: history.slice(0, -1),
				current: { ...previous, revision },
				proposal: undefined,
				notice: undefined,
			};
		}
		case "decline":
			return { ...state, proposal: undefined };
		case "accept":
			if (proposal?.scenario)
				return updateBoard(
					state,
					{ type: "start", scenario: proposal.scenario, mode: proposal.mode ?? "Practice" },
					revision,
				);
			if (!current || current.mode !== "Practice" || current.revision !== proposal?.revision || !proposal.graph)
				return stale;
			return updateBoard(state, { type: "change", graph: proposal.graph }, revision);
		case "receive": {
			const { input, id } = event;
			if (state.seen === id) return state;
			const next = { ...state, seen: id, notice: undefined };
			if (input.scenario) {
				if (input.action === "open" && (!current || current.revision === input.revision))
					return updateBoard(next, { type: "start", scenario: input.scenario, mode: input.mode ?? "Practice" }, revision);
				return { ...next, proposal: input };
			}
			// A hint can arrive after more test work. Preserve all work before the hint,
			// but never move a different exercise into Practice.
			if (input.action === "hint" && history.some((h) => h.revision === input.revision))
				return updateBoard(next, { type: "hint" }, revision);
			if (!current || current.revision !== input.revision) return { ...stale, seen: id };
			if (input.action === "hint") return updateBoard(next, { type: "hint" }, revision);
			if (!input.graph || !validGraph(current.scenario, input.graph))
				return { ...next, notice: "Invalid tutor edit. The board is unchanged." };
			if (current.mode === "Test") return { ...next, notice: "Tutor edits are off during a test." };
			if (current.mode === "Practice") return { ...next, open: true, proposal: input };
			return { ...updateBoard(next, { type: "change", graph: input.graph }, revision), open: true, notice: input.summary };
		}
	}
}

function restore(key: string): Workspace {
	try {
		const raw = localStorage.getItem(key);
		if (!raw) return emptyWorkspace;
		const saved = JSON.parse(raw);
		if (
			(!saved.current || isBoardSnapshot(saved.current)) &&
			(!saved.studio || validStudio(saved.studio)) &&
			(!saved.lab ||
				((!saved.lab.current || isSimulationSnapshot(saved.lab.current)) &&
					saved.lab.history.every(isSimulationSnapshot) &&
					saved.lab.attempts.every(isSimulationSnapshot) &&
					(!saved.lab.pending || isSimulationInput(saved.lab.pending)))) &&
			saved.attempts.every(isBoardSnapshot) &&
			saved.history.every(isBoardSnapshot) &&
			(!saved.proposal || isBoardInput(saved.proposal)) &&
			(!saved.proposal?.graph ||
				(saved.current &&
					saved.proposal.revision === saved.current.revision &&
					validGraph(saved.current.scenario, saved.proposal.graph))) &&
			(saved.notice === undefined || typeof saved.notice === "string") &&
			typeof saved.open === "boolean" &&
			Number.isFinite(saved.width)
		)
			return saved;
	} catch {
		/* Surface unavailable storage in the panel. */
	}
	return { ...emptyWorkspace, notice: "Could not recover the saved board." };
}

export function useExerciseWorkspace(chatId: string, messages: readonly LhMessage[]) {
	const key = "learnharness.board.v1." + chatId;
	const [state, dispatch] = useReducer(
		(s: Workspace, e: { event: BoardEvent; revision: string }) => updateBoard(s, e.event, e.revision),
		key,
		restore,
	);
	const [failed, setFailed] = useState(false);
	const [full, setFull] = useState(false);
	const [selection, select] = useState<string>();
	const act = (event: BoardEvent) => dispatch({ event, revision: crypto.randomUUID() });
	useLayoutEffect(() => {
		if (state === emptyWorkspace) return;
		try {
			localStorage.setItem(key, JSON.stringify(state));
			setFailed(false);
		} catch {
			setFailed(true);
		}
	}, [key, state]);

	const result = messages.findLast(
		(m) =>
			m.role === "toolResult" &&
			(m.toolName === "exercise_board" || m.toolName === "simulation" || m.toolName === "experience") &&
			!m.isError,
	);
	useEffect(() => {
		if (result?.role !== "toolResult" || state.seen === result.toolCallId) return;
		if (result.toolName === "experience") {
			if (isExperienceDelivery(result.details))
				dispatch({
					event: { type: "studio", action: { type: "receive", input: result.details }, id: result.toolCallId },
					revision: crypto.randomUUID(),
				});
			return;
		}
		if (result.toolName === "simulation") {
			if (isSimulationInput(result.details))
				dispatch({
					event: { type: "lab", action: { type: "tutor", input: result.details }, id: result.toolCallId },
					revision: crypto.randomUUID(),
				});
			return;
		}
		if (!isBoardInput(result.details)) return;
		dispatch({ event: { type: "receive", input: result.details, id: result.toolCallId }, revision: crypto.randomUUID() });
	}, [result, state.seen]);

	const selected = state.current?.scenario.graph.nodes.find((n) => n.id === selection)?.id;
	function forChat(requestHelp: boolean): ExerciseSnapshot | undefined {
		if (!state.open) return;
		if (state.custom) {
			const snap = state.studio?.current;
			if (snap?.mode === "Test" && requestHelp) {
				const revision = crypto.randomUUID();
				dispatch({ event: { type: "studio", action: { type: "hint" } }, revision });
				return { ...snap, revision, mode: "Practice" };
			}
			return snap;
		}
		if (state.simulating) {
			const snap = state.lab?.current;
			if (snap?.mode === "Test" && requestHelp) {
				const revision = crypto.randomUUID();
				dispatch({ event: { type: "lab", action: { type: "hint" } }, revision });
				return { ...snap, revision, mode: "Practice" };
			}
			return snap;
		}
		if (!state.current) return;
		const snapshot = { ...state.current, selected };
		if (snapshot.mode === "Test" && requestHelp) {
			const revision = crypto.randomUUID();
			dispatch({ event: { type: "hint" }, revision });
			return { ...snapshot, mode: "Practice" as const, revision };
		}
		return snapshot;
	}
	return { chatId, state, act, forChat, selected, select, full, setFull, failed };
}
export type ExerciseWorkspace = ReturnType<typeof useExerciseWorkspace>;
