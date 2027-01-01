/**
 * Plugin session kinds + record kinds — registration validation (stage B,
 * owner principles P1–P5 confirmed 2026-11-17).
 *
 * P1: capabilities are runtime registrations at activation; definitions
 * carry LOCAL ids and the host namespaces them "<pluginId>:<localId>".
 * P2: a session kind is the one contribution that replaces — its per-phase
 * prompt text stands in for the native phase fragments, and its tool delta
 * (same shape as the user's tool toggles: false removes) narrows the native
 * phase tools; forced tools stay. P4: record knobs live on the record
 * (chunkTokens default 4096, minimum 500).
 *
 * Pure and browser-safe: no IO, no host state. Prepared values are frozen
 * snapshots so later mutation of a plugin's own definition object changes
 * nothing.
 */

import type { PluginPracticeLifecyclePair, PluginPromptPart, PluginRecordKindDefinition, PluginSessionKindDefinition, PluginSessionKindPrompt } from "./plugins.ts";
import { PLUGIN_KIND_LOCAL_ID_PATTERN, isPluginSessionShape, isRecordKindRef } from "./session-kinds.ts";
import type { PluginSessionKindId } from "./contracts/chat.ts";

/** Default and floor for a record's extraction chunk budget (the graph's own
 *  extractionChunkTokens default/minimum, applied per record — P4). */
export const RECORD_CHUNK_TOKENS_DEFAULT = 4096;
export const RECORD_CHUNK_TOKENS_MIN = 500;

/** Native tools a session kind can never remove (lockout-critical: the
 *  phase seam, the plan the teacher's questions validate against, and the
 *  practice problem's only close). */
export const FORCED_SESSION_KIND_TOOLS = Object.freeze({ prober: Object.freeze(["probe_done"]), teacher: Object.freeze(["plan_init"]), practice: Object.freeze(["conclude"]), free: Object.freeze([]) });

/** A phase a plugin session kind can prompt and narrow. */
export type SessionKindPhase = keyof typeof FORCED_SESSION_KIND_TOOLS;
/** The phases each shape runs. */
const SESSION_SHAPE_PHASES = Object.freeze({ teaching: Object.freeze(["prober", "teacher"] as const), practice: Object.freeze(["practice"] as const), free: Object.freeze(["free"] as const) });

type ToolDelta = Readonly<Record<string, boolean>>;
interface PreparedPluginSessionKindBase {
	/** Full id "<pluginId>:<localId>". */
	readonly id: PluginSessionKindId;
	readonly localId: string;
	readonly pluginId: string;
	readonly label: string;
	/** "graph", a full plugin record kind id, or absent for no extraction. */
	readonly record?: string;
	readonly icon?: string;
}
export type PreparedPluginSessionKind = PreparedPluginSessionKindBase & (
	| { readonly shape: "teaching"; readonly prompts: { readonly prober: PluginSessionKindPrompt; readonly teacher: PluginSessionKindPrompt }; readonly tools: { readonly prober: ToolDelta; readonly teacher: ToolDelta }; readonly quizTypes?: readonly string[] }
	| { readonly shape: "practice"; readonly prompts: { readonly practice: PluginSessionKindPrompt }; readonly tools: { readonly practice: ToolDelta }; readonly practiceLifecycle?: { readonly problems: readonly PluginPracticeLifecyclePair[] } }
	| { readonly shape: "free"; readonly prompts: { readonly free: PluginSessionKindPrompt }; readonly tools: { readonly free: ToolDelta } }
);

export interface PreparedPluginRecordKind {
	readonly id: PluginSessionKindId;
	readonly localId: string;
	readonly pluginId: string;
	readonly label: string;
	readonly chunkTokens: number;
	readonly extract: PluginRecordKindDefinition["extract"];
	readonly practiceTargets?: NonNullable<PluginRecordKindDefinition["practiceTargets"]>;
	readonly purge?: NonNullable<PluginRecordKindDefinition["purge"]>;
}

const NATIVE_TOOL_NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const LIFECYCLE_TYPE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const object = (value: unknown): value is Record<string, unknown> =>
	value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

function localIdOf(value: unknown, what: string): string {
	if (typeof value !== "string" || !PLUGIN_KIND_LOCAL_ID_PATTERN.test(value)) throw new Error(`Invalid plugin ${what} id: use lowercase words joined by hyphens`);
	return value;
}

function toolDelta(value: unknown, phase: SessionKindPhase): Readonly<Record<string, boolean>> {
	if (value === undefined) return Object.freeze({});
	if (!object(value)) throw new Error(`Plugin session kind tools.${phase} must be a map of native tool names to booleans`);
	const delta: Record<string, boolean> = {};
	for (const [name, enabled] of Object.entries(value)) {
		if (!NATIVE_TOOL_NAME.test(name) || typeof enabled !== "boolean") throw new Error(`Plugin session kind tools.${phase} must be a map of native tool names to booleans`);
		delta[name] = enabled;
	}
	return Object.freeze(delta);
}

function preparePhasePrompt(value: unknown, phase: SessionKindPhase, knownSegments: ReadonlySet<string>): PluginSessionKindPrompt {
	if (typeof value === "string" && text(value)) return value;
	if (!Array.isArray(value) || value.length === 0) throw new Error(`Plugin session kind prompts.${phase} requires nonempty text or an ordered prompt list`);
	return Object.freeze(Array.from(value, (part: unknown, index): PluginPromptPart => {
		if (object(part) && Object.keys(part).length === 1) {
			if (typeof part.text === "string" && text(part.text) && Object.hasOwn(part, "text")) return Object.freeze({ text: part.text });
			if (typeof part.segment === "string" && Object.hasOwn(part, "segment")) {
				if (!knownSegments.has(part.segment)) throw new Error(`Plugin session kind prompts.${phase}[${index}] references an unknown host segment: ${part.segment}`);
				return Object.freeze({ segment: part.segment });
			}
		}
		throw new Error(`Plugin session kind prompts.${phase}[${index}] must specify exactly one of text or segment`);
	}));
}

export function preparePluginSessionKind(pluginId: string, definition: PluginSessionKindDefinition, knownSegments: ReadonlySet<string> = new Set()): PreparedPluginSessionKind {
	if (!object(definition)) throw new Error("Invalid plugin session kind definition");
	const localId = localIdOf(definition.id, "session kind");
	if (!text(definition.label)) throw new Error("Plugin session kind requires a nonempty label");
	const record = definition.record;
	if (record !== undefined && !isRecordKindRef(record)) throw new Error('Plugin session kind record must be "graph" or a "<pluginId>:<recordKindId>" id');
	const shape: unknown = definition.shape ?? "teaching";
	if (!isPluginSessionShape(shape)) throw new Error('Plugin session kind shape must be "teaching", "practice" or "free"');
	const phases: readonly SessionKindPhase[] = SESSION_SHAPE_PHASES[shape];
	const quizTypes = (definition as { quizTypes?: unknown }).quizTypes;
	if (quizTypes !== undefined && (shape !== "teaching" || !Array.isArray(quizTypes) || quizTypes.length === 0 || !Array.from(quizTypes).every(id => typeof id === "string" && LIFECYCLE_TYPE_ID.test(id)))) {
		throw new Error("Plugin session kind quizTypes requires a nonempty list of local quiz type ids on a teaching kind");
	}
	let practiceLifecycle: { readonly problems: readonly PluginPracticeLifecyclePair[] } | undefined;
	const lifecycle = (definition as { practiceLifecycle?: unknown }).practiceLifecycle;
	if (lifecycle !== undefined) {
		if (shape !== "practice" || !object(lifecycle) || !Array.isArray(lifecycle.problems) || lifecycle.problems.length === 0) {
			throw new Error("Plugin session kind practiceLifecycle requires nonempty problem/conclusion pairs on a practice kind");
		}
		const pairs = new Map<string, PluginPracticeLifecyclePair>();
		for (const pair of lifecycle.problems) {
			if (!object(pair) || typeof pair.problemTypeId !== "string" || typeof pair.concludeTypeId !== "string" ||
				!LIFECYCLE_TYPE_ID.test(pair.problemTypeId) || !LIFECYCLE_TYPE_ID.test(pair.concludeTypeId)) {
				throw new Error("Plugin practice lifecycle pairs must use local problem and conclusion type ids");
			}
			const existing = pairs.get(pair.problemTypeId);
			if (existing && existing.concludeTypeId !== pair.concludeTypeId) throw new Error("A selected problem type can have only one conclusion type per session kind");
			pairs.set(pair.problemTypeId, Object.freeze({ problemTypeId: pair.problemTypeId, concludeTypeId: pair.concludeTypeId }));
		}
		practiceLifecycle = Object.freeze({ problems: Object.freeze([...pairs.values()]) });
	}
	const prompts = definition.prompts as unknown;
	if (!object(prompts)) throw new Error(`Plugin session kind requires ${phases.map(phase => `prompts.${phase}`).join(" and ")}`);
	const tools = definition.tools as unknown;
	if (tools !== undefined && !object(tools)) throw new Error("Plugin session kind tools must be an object keyed by phase");
	// A phase the shape does not run would be silently ignored: refuse it.
	for (const phase of Object.keys(FORCED_SESSION_KIND_TOOLS) as SessionKindPhase[]) {
		if (phases.includes(phase)) continue;
		if (prompts[phase] !== undefined) throw new Error(`Plugin session kind prompts.${phase} does not apply to a ${shape}-shaped kind`);
		if (tools?.[phase] !== undefined) throw new Error(`Plugin session kind tools.${phase} does not apply to a ${shape}-shaped kind`);
	}
	if (definition.icon !== undefined && !text(definition.icon)) throw new Error("Plugin session kind icon must be nonempty SVG markup");
	const phased = <T>(make: (phase: SessionKindPhase) => T) => Object.freeze(Object.fromEntries(phases.map((phase) => [phase, make(phase)])));
	return Object.freeze({
		id: `${pluginId}:${localId}` as PluginSessionKindId,
		localId,
		pluginId,
		label: definition.label,
		...(record !== undefined ? { record } : {}),
		shape,
		...(quizTypes !== undefined ? { quizTypes: Object.freeze([...new Set(quizTypes as string[])]) } : {}),
		...(practiceLifecycle ? { practiceLifecycle } : {}),
		prompts: phased((phase) => preparePhasePrompt(prompts[phase], phase, knownSegments)),
		tools: phased((phase) => toolDelta(tools?.[phase], phase)),
		...(definition.icon !== undefined ? { icon: definition.icon } : {}),
	}) as PreparedPluginSessionKind;
}

export function preparePluginRecordKind(pluginId: string, definition: PluginRecordKindDefinition): PreparedPluginRecordKind {
	if (!object(definition)) throw new Error("Invalid plugin record kind definition");
	const localId = localIdOf(definition.id, "record kind");
	if (!text(definition.label)) throw new Error("Plugin record kind requires a nonempty label");
	const chunkTokens = definition.chunkTokens ?? RECORD_CHUNK_TOKENS_DEFAULT;
	if (!Number.isInteger(chunkTokens) || chunkTokens < RECORD_CHUNK_TOKENS_MIN) throw new Error(`Plugin record kind chunkTokens must be an integer of at least ${RECORD_CHUNK_TOKENS_MIN}`);
	if (typeof definition.extract !== "function") throw new Error("Plugin record kind requires an extract(batch) function");
	if (definition.purge !== undefined && typeof definition.purge !== "function") throw new Error("Plugin record kind purge must be a function");
	const targets = definition.practiceTargets;
	const description = targets?.description;
	const resolve = targets?.resolve;
	if (targets !== undefined && (!object(targets) || !text(description) || typeof resolve !== "function")) {
		throw new Error("Plugin record kind practiceTargets requires a nonempty description and resolve(targets, context) function");
	}
	return Object.freeze({
		id: `${pluginId}:${localId}` as PluginSessionKindId,
		localId,
		pluginId,
		label: definition.label,
		chunkTokens,
		extract: definition.extract.bind(definition),
		...(typeof resolve === "function" && description !== undefined ? { practiceTargets: Object.freeze({ description, resolve: resolve.bind(targets) }) } : {}),
		...(definition.purge ? { purge: definition.purge.bind(definition) } : {}),
	});
}

/** Apply a session kind's phase delta to a native tool set: false removes,
 *  forced tools always stay. User toggles were applied before (false wins). */
export function applySessionKindToolDelta<T extends { name: string }>(tools: readonly T[], delta: Readonly<Record<string, boolean>>, phase: SessionKindPhase, selected = false): T[] {
	const forced: readonly string[] = FORCED_SESSION_KIND_TOOLS[phase];
	const selectedPractice = selected && phase === "practice";
	const nativeProblem = selectedPractice && tools.some(tool => tool.name === "problem" && delta.problem !== false);
	return tools.filter(tool => selectedPractice && tool.name === "conclude"
		? nativeProblem
		: selectedPractice && tool.name === "amend_conclude"
			? nativeProblem && delta[tool.name] !== false
			: delta[tool.name] !== false || forced.includes(tool.name));
}
