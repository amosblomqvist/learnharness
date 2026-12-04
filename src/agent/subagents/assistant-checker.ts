import { randomUUID } from "node:crypto";
import type { PiEngine } from "../models.ts";
import { runTeachingAssistant, type TeachingAssistantRun } from "./teaching-assistant.ts";
import {
	ASSISTANT_REPAIR_LIMIT,
	assistantCheckPrompt,
	assistantRepairCount,
	assistantRepairDelivered,
	assistantSteerId,
	assistantSteerText,
	buildAssistantCheckSteer,
	checkAnchorOf,
	hasLearnerVisibleOutput,
	locateRenderFailures,
	messagesSinceLearner,
	renderFailureKey,
	serializeForAssistant,
	splitFindings,
	turnEndedBadly,
	type AssistantCheckView,
	type RenderFailure,
} from "../../core/assistant-check.ts";
import type { AssistantCheck, AssistantFinding, CallUsage } from "../../core/contracts/chat.ts";
import { emit } from "../../core/events.ts";
import type { LhMarkerMessage, LhMessage } from "../../core/native-messages.ts";
import type { ChatStore } from "../../core/ports.ts";

/**
 * THE TEACHING ASSISTANT'S CHECK, the service half: when a check runs, and
 * what happens to what it finds.
 *
 * Two things start a check: a teaching or practice turn settling, and the
 * learner's app reporting a block it could not render. A report that arrives
 * while a turn is running waits for that turn's own check; one that arrives
 * later starts a check of its own, limited to the failures. A turn's check
 * waits a moment first (ASSISTANT_CHECK_GRACE_MS): a block that ends the
 * turn is still compiling in the browser when the turn settles, and its
 * failure should join the same check. One check runs per session at a time;
 * requests that arrive meanwhile are merged and run after it.
 *
 * Outcomes:
 *   render failures + presentation findings → one note to the teacher
 *     through the wake pipeline (an `assistant-check` marker), at most
 *     ASSISTANT_REPAIR_LIMIT in a row since the learner last spoke; past the
 *     limit, or when automatic turns are not allowed, they stay on the card.
 *   content findings → the card only; the learner decides.
 * Render failures are facts the app recorded: they reach the teacher even
 * when the assistant model is unavailable or its call fails.
 *
 * Layering: nothing here imports src/server. The engine, turn liveness and
 * the wake pipeline are injected by src/server/assistant-check.ts.
 */

export type AssistantEngineResult =
	| { ok: true; engine: PiEngine; modelId: string; usageAdmitted: () => boolean }
	| { ok: false; status: 503; body: unknown };

export interface AssistantCheckerDeps {
	chatStore: Pick<ChatStore, "getChat" | "updateAssistantChecks" | "appendTurnUsage">;
	engineFor: () => Promise<AssistantEngineResult>;
	isTurnRunning: (chatId: string) => boolean;
	/** Whether an automatic teacher turn may start for this session now. */
	automaticAllowed: (chatId: string) => boolean;
	/** Hand a note to the wake pipeline. Resolves once it is in the transcript. */
	deliver: (steer: LhMarkerMessage) => Promise<void>;
	/** The model call (tests script it). */
	run?: (run: TeachingAssistantRun) => Promise<AssistantFinding[]>;
	now?: () => string;
	newId?: () => string;
}

export interface AssistantChecker {
	/** A turn settled; `turnIds` are the messages it added. The check starts
	 *  after `graceMs`, so a render failure reported in between joins it.
	 *  Resolves when the check (and anything queued behind it) is done. Never rejects. */
	turnSettled(chatId: string, turnIds: readonly string[], graceMs?: number): Promise<void>;
	/** The learner's app could not render these. Never rejects. */
	renderFailures(chatId: string, failures: readonly RenderFailure[]): Promise<void>;
	/** Queue again any note that never reached the transcript (a restart, a refused wake). */
	restoreRepairs(chatId: string): void;
	/** The session's cards, dismissed ones left out. Null when the session is gone. */
	list(chatId: string): AssistantCheckView[] | null;
	dismiss(chatId: string, checkId: string): "ok" | "queued" | "not_found";
	markSent(chatId: string, checkId: string): "ok" | "not_found";
}

interface CheckRequest { turnIds: string[]; render: boolean }
interface ChatState {
	/** Reported failures not yet handled, by fingerprint and reported message. */
	failures: Map<string, RenderFailure>;
	pending?: CheckRequest;
	run?: { controller: AbortController; done: Promise<void> };
}
interface AssistantCheckGlobal { __lhAssistantChecks?: Map<string, ChatState> }
/** Shared across module instances (Next compiles each route entry separately). */
const states = (): Map<string, ChatState> => ((globalThis as typeof globalThis & AssistantCheckGlobal).__lhAssistantChecks ??= new Map());

function stateOf(chatId: string): ChatState {
	let state = states().get(chatId);
	if (!state) states().set(chatId, state = { failures: new Map() });
	return state;
}

/** Cancel a session's check and forget its reported failures (session deletion, a move). */
export function abortAssistantCheck(chatId: string): boolean {
	const state = states().get(chatId);
	states().delete(chatId);
	if (!state?.run) return false;
	state.run.controller.abort();
	return true;
}

/** How long a settled turn's check waits for the browser to report blocks
 *  that were still rendering when the turn ended. The check is silent, so
 *  the wait costs the learner nothing. */
export const ASSISTANT_CHECK_GRACE_MS = 3000;

/** Resolves after `ms`, or at once when the signal aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (ms <= 0 || signal.aborted) return resolve();
		const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
		const timer = setTimeout(done, ms);
		signal.addEventListener("abort", done, { once: true });
	});
}

const isAbort = (error: unknown) => (error as { name?: string } | null)?.name === "AbortError";

export function createAssistantChecker(deps: AssistantCheckerDeps): AssistantChecker {
	const now = deps.now ?? (() => new Date().toISOString());
	const newId = deps.newId ?? (() => `ac_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`);
	const run = deps.run ?? runTeachingAssistant;

	async function execute(chatId: string, request: CheckRequest, signal: AbortSignal): Promise<void> {
		const state = stateOf(chatId);
		const record = deps.chatStore.getChat(chatId);
		if (!record || record.kind === "intake") { state.failures.clear(); return; }
		// A report that arrives while a turn runs waits for that turn's own
		// check: the block it names may not be in the record yet.
		const live = deps.isTurnRunning(chatId);
		if (live && request.turnIds.length === 0) return;

		const requested = new Set(request.turnIds);
		let checked: LhMessage[] = record.messages.filter((message) => requested.has(message.id));
		let renderOnly = false;
		if (checked.length === 0 || turnEndedBadly(checked)) {
			// No turn to check (a late report, or a turn that failed): only
			// reported failures in what the teacher said since the learner spoke.
			renderOnly = true;
			checked = messagesSinceLearner(record.messages);
		}
		// Where a reported block may be: what the teacher said since the learner
		// spoke, and the checked turn, in record order.
		const since = new Set(messagesSinceLearner(record.messages).map((message) => message.id));
		const inScope = new Set(checked.map((message) => message.id));
		const recent = record.messages.filter((message) => since.has(message.id) || inScope.has(message.id));
		const handled = new Set((record.assistantChecks ?? []).flatMap((check) => check.failureKeys ?? []));
		const reported = [...state.failures.entries()];
		const located = locateRenderFailures(reported.map(([, failure]) => failure), recent);
		const fresh = located.filter((entry) => !handled.has(entry.key));
		const failures = fresh.map((entry) => entry.failure);
		const failureKeys = fresh.map((entry) => entry.key);
		// What this run settles: with no turn running, every report (placed and
		// handled or covered below, or not the teacher's at all, like a side
		// answer's block). While a turn runs, only the ones it could place: an
		// unplaced report may be that turn's, so it stays.
		const squashed = (text: string) => text.replace(/\s+/g, "");
		const placedSources = new Set(located.map((entry) => squashed(entry.failure.source)));
		for (const [key, failure] of reported) {
			if (!live || placedSources.has(squashed(failure.source))) state.failures.delete(key);
		}

		if (failures.length === 0 && (renderOnly || !hasLearnerVisibleOutput(checked))) return;
		const anchor = (renderOnly ? fresh.at(-1)?.messageId : undefined) ?? checkAnchorOf(checked);
		if (!anchor) return;

		let findings: AssistantFinding[] = [];
		const resolved = await deps.engineFor();
		if (resolved.ok) {
			const steps: CallUsage[] = [];
			try {
				const { earlier, turn } = serializeForAssistant(record.messages, new Set(checked.map((message) => message.id)));
				findings = await run({
					prompt: assistantCheckPrompt({ kind: record.kind, earlier, turn, failures, renderOnly }),
					engine: resolved.engine,
					modelId: resolved.modelId,
					signal,
					chatId,
					onUsage: (usage) => steps.push(...usage),
				});
			} catch (error) {
				if (isAbort(error) || signal.aborted) throw error;
				// The recorded failures still go to the teacher, undiagnosed.
				console.error(`[chat ${chatId}] teaching assistant failed:`, error);
			} finally {
				// Money was spent whether or not a review came of it.
				if (steps.length > 0 && resolved.usageAdmitted()) {
					try {
						deps.chatStore.appendTurnUsage(chatId, { id: `acu_${randomUUID()}`, kind: "assistant-check", messageId: anchor, at: now(), model: resolved.modelId, steps });
						emit("record-changed", { chatId }); // an open chat refreshes its cost
					} catch { /* the session was deleted: no usage destination */ }
				}
			}
		} else {
			console.info(`[chat ${chatId}] teaching assistant skipped — ${JSON.stringify(resolved.body)}`);
		}
		if (signal.aborted) return;
		if (renderOnly) findings = findings.filter((finding) => finding.category === "render");

		const { repairable, content, diagnoses, extra } = splitFindings(failures, findings);
		if (repairable.length === 0 && content.length === 0) return;
		const current = deps.chatStore.getChat(chatId);
		if (!current) return;
		const id = newId();
		let repair: AssistantCheck["repair"];
		let manual: AssistantCheck["manual"];
		if (repairable.length > 0) {
			// Notes still waiting to be delivered count too: they will land.
			const waiting = (current.assistantChecks ?? []).filter((check) => check.repair && !assistantRepairDelivered(check, current.messages)).length;
			if (assistantRepairCount(current.messages) + waiting >= ASSISTANT_REPAIR_LIMIT) manual = "limit";
			else if (!deps.automaticAllowed(chatId)) manual = "background-off";
			else repair = { steerId: assistantSteerId(id), content: assistantSteerText({ kind: current.kind, failures, diagnoses, extra }) };
		}
		const check: AssistantCheck = {
			id, messageId: anchor, at: now(), findings: [...repairable, ...content],
			...(failureKeys.length > 0 ? { failureKeys } : {}),
			...(repair ? { repair } : {}),
			...(manual ? { manual } : {}),
		};
		if (deps.chatStore.updateAssistantChecks(chatId, (checks) => [...checks, check]) === null) return;
		emit("assistant-checks-changed", { chatId });
		if (repair) sendRepair(chatId, check);
	}

	function sendRepair(chatId: string, check: AssistantCheck): void {
		if (!check.repair) return;
		void deps.deliver(buildAssistantCheckSteer(chatId, check.id, check.repair.content, check.failureKeys)).then(
			() => emit("assistant-checks-changed", { chatId }), // queued → delivered
			(error) => console.error(`[chat ${chatId}] teaching assistant note was not delivered:`, error),
		);
	}

	/** One check per session: run the request now (after `graceMs`), or merge
	 *  it into the one waiting behind the check in flight. */
	function schedule(chatId: string, request: CheckRequest, graceMs = 0): Promise<void> {
		const state = stateOf(chatId);
		state.pending = state.pending
			? { turnIds: [...state.pending.turnIds, ...request.turnIds], render: state.pending.render || request.render }
			: request;
		if (state.run) return state.run.done;
		const controller = new AbortController();
		const done = (async () => {
			await pause(graceMs, controller.signal);
			while (state.pending && !controller.signal.aborted) {
				const next = state.pending;
				state.pending = undefined;
				try { await execute(chatId, next, controller.signal); }
				catch (error) { if (!isAbort(error)) console.error(`[chat ${chatId}] teaching assistant check failed:`, error); }
			}
		})().finally(() => { if (state.run?.controller === controller) state.run = undefined; });
		state.run = { controller, done };
		return done;
	}

	return {
		turnSettled(chatId, turnIds, graceMs = 0) {
			return schedule(chatId, { turnIds: [...turnIds], render: false }, graceMs);
		},
		renderFailures(chatId, failures) {
			const state = stateOf(chatId);
			for (const failure of failures) state.failures.set(`${failure.messageId ?? ""}|${renderFailureKey(failure)}`, failure);
			return schedule(chatId, { turnIds: [], render: true });
		},
		restoreRepairs(chatId) {
			const record = deps.chatStore.getChat(chatId);
			if (!record) return;
			for (const check of record.assistantChecks ?? []) {
				if (check.repair && !assistantRepairDelivered(check, record.messages)) sendRepair(chatId, check);
			}
		},
		list(chatId) {
			const record = deps.chatStore.getChat(chatId);
			if (!record) return null;
			return (record.assistantChecks ?? []).filter((check) => !check.dismissedAt).map(({ repair, failureKeys: _failureKeys, ...rest }) => ({
				...rest,
				...(repair ? { repair: assistantRepairDelivered({ repair }, record.messages) ? "delivered" as const : "queued" as const } : {}),
			}));
		},
		dismiss(chatId, checkId) {
			const record = deps.chatStore.getChat(chatId);
			const check = record?.assistantChecks?.find((entry) => entry.id === checkId);
			if (!record || !check) return "not_found";
			if (check.repair && !assistantRepairDelivered(check, record.messages)) return "queued";
			deps.chatStore.updateAssistantChecks(chatId, (checks) => checks.map((entry) => entry.id === checkId && !entry.dismissedAt ? { ...entry, dismissedAt: now() } : entry));
			emit("assistant-checks-changed", { chatId });
			return "ok";
		},
		markSent(chatId, checkId) {
			const record = deps.chatStore.getChat(chatId);
			if (!record?.assistantChecks?.some((entry) => entry.id === checkId)) return "not_found";
			deps.chatStore.updateAssistantChecks(chatId, (checks) => checks.map((entry) => entry.id === checkId && !entry.sentAt ? { ...entry, sentAt: now() } : entry));
			emit("assistant-checks-changed", { chatId });
			return "ok";
		},
	};
}
