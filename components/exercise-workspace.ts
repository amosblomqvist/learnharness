import { emptyStudio, updateStudio, validStudio, type Studio, type StudioAction } from "./experience-state";
import { isExperienceDelivery } from "@/src/core";
import { emptyLab, updateLab, type Lab, type LabAction } from "./simulation-state";
import { onScreen, updateStory, validStory, type StoryAction, type StoryShelf } from "./story-state";
import { fetchStory, postStoryOutcome } from "./story-client";
import { isSimulationInput, isSimulationSnapshot, type ExerciseSnapshot } from "@/src/core";
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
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
	type StoryPosition,
	type StoryToolDetails,
} from "@/src/core";

export interface Workspace {
	current?: BoardSnapshot;
	lab?: Lab;
	studio?: Studio;
	custom?: boolean;
	simulating?: boolean;
	/** The panel shows the latest story. */
	storying?: boolean;
	story?: StoryShelf;
	/** The story panel opens at 60% of the window until the learner sizes it. */
	storyWidth?: number;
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
	| { type: "story"; action: StoryAction; id?: string }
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
			return { ...state, simulating: event.simulation, custom: event.custom, storying: false, notice: undefined };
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
				storying: activate ? false : state.storying,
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
				storying: activate ? false : state.storying,
				simulating: (activate || state.simulating) && !!(lab.current || lab.pending),
			};
		}
		case "story": {
			if (event.id && state.seen === event.id) return state;
			const story = updateStory(state.story, event.action);
			const { action } = event;
			const opens = (action.type === "receive" && action.record.action === "open" && !action.record.outcome) || action.type === "play";
			return {
				...state,
				story,
				seen: event.id ?? state.seen,
				notice: undefined,
				open: opens || state.open,
				storying: opens || state.storying,
				simulating: opens ? false : state.simulating,
				custom: opens ? false : state.custom,
			};
		}
		case "toggle": {
			// Leaving a story that is not over counts as closing it.
			const closing = state.open && state.storying;
			const story = closing ? updateStory(state.story, { type: "end", outcome: "closed" }) : state.story;
			return { ...state, open: !state.open, story, storying: closing ? false : state.storying };
		}
		case "resize":
			return state.storying ? { ...state, storyWidth: event.width } : { ...state, width: event.width };
		case "start":
			return {
				...state,
				open: true,
				simulating: false,
				storying: false,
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
				return updateBoard(state, { type: "start", scenario: proposal.scenario, mode: proposal.mode ?? "Practice" }, revision);
			if (!current || current.mode !== "Practice" || current.revision !== proposal?.revision || !proposal.graph) return stale;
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

/** A story that is over doesn't come back by itself. */
export function settleStory(saved: Workspace): Workspace {
	return saved.storying && (!saved.story || saved.story.outcome) ? { ...saved, open: false, storying: false } : saved;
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
			(saved.story === undefined || validStory(saved.story)) &&
			(saved.storyWidth === undefined || Number.isFinite(saved.storyWidth)) &&
			typeof saved.open === "boolean" &&
			Number.isFinite(saved.width)
		)
			return settleStory(saved);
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
			(m.toolName === "exercise_board" || m.toolName === "simulation" || m.toolName === "experience" || m.toolName === "story") &&
			!m.isError,
	);
	useEffect(() => {
		if (result?.role !== "toolResult" || state.seen === result.toolCallId) return;
		if (result.toolName === "story") {
			const { storyId } = (result.details ?? {}) as Partial<StoryToolDetails>;
			if (typeof storyId !== "string" || fetching.current === result.toolCallId) return;
			fetching.current = result.toolCallId;
			void fetchStory(storyId).then(
				(record) =>
					record &&
					dispatch({ event: { type: "story", action: { type: "receive", record }, id: result.toolCallId }, revision: crypto.randomUUID() }),
			);
			return;
		}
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

	// The tutor is told how the learner left a story, once.
	const fetching = useRef<string | undefined>(undefined);
	const telling = useRef<string | undefined>(undefined);
	useEffect(() => {
		const { story } = state;
		if (!story?.outcome || story.posted || telling.current === story.id) return;
		telling.current = story.id;
		void postStoryOutcome(story.id, story.outcome, story.scene).then((ok) => {
			if (ok) dispatch({ event: { type: "story", action: { type: "posted", id: story.id } }, revision: crypto.randomUUID() });
			// Not saved: the next change in the panel tries again.
			else telling.current = undefined;
		});
	}, [state]);
	// The open story registers how to pause itself.
	const storyControl = useRef<{ pause(): void } | undefined>(undefined);
	/** A message sent while a story is open and not over pauses it, and tells the tutor where the learner is. */
	function forStory(): StoryPosition | undefined {
		const story = onScreen(state.story, state.open && !!state.storying);
		if (!story) return;
		storyControl.current?.pause();
		return { id: story.id, scene: story.scene };
	}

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
	return { chatId, state, act, forChat, forStory, storyControl, selected, select, full, setFull, failed };
}
export type ExerciseWorkspace = ReturnType<typeof useExerciseWorkspace>;
