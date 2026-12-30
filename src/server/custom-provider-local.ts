/**
 * llama.cpp, Ollama and LM Studio publish effort levels, and Ollama and LM
 * Studio their context size, outside `/v1/models`. This fills in what that list
 * left out. The list's `owned_by` names the server, so an unrecognized server
 * gets no extra request. No lookup here loads or wakes a model.
 */

import { parseThinkingLevels, type CustomModel } from "../core/settings.ts";
import { readBoundedJson } from "./custom-provider-body.ts";

/** All lookups for one connect share this deadline. */
const LOOKUP_TIMEOUT_MS = 5_000;
const LOOKUP_CONCURRENCY = 8;
const LOOKUP_BODY_LIMIT = 8 * 1024 * 1024;

type Details = Pick<CustomModel, "reasoning" | "thinkingLevels" | "canTurnOff" | "context">;
/** Requests JSON from a path on the server. Throws on any failure. */
type Ask = (path: string, body?: object) => Promise<Record<string, unknown>>;
type Lookup = (ask: Ask, models: readonly CustomModel[], add: (model: CustomModel, details: Details) => void) => Promise<void>;

const record = (value: unknown): Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const tokens = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;

/** Details for a model whose only control is thinking on or off. Pi has no
 *  plain "on", so one level stands for it. These servers read any level as on. */
const onOff = (canTurnOff: boolean): Details => ({ reasoning: true, thinkingLevels: ["medium"], canTurnOff });

/** Details from the options a server lists for a model. Undefined when they
 *  hold no way to think. */
function fromOptions(options: readonly unknown[], on: unknown, off: unknown): Details | undefined {
	const canTurnOff = options.includes(off);
	const thinkingLevels = parseThinkingLevels(options).filter((level) => level !== "off");
	if (thinkingLevels.length) return { reasoning: true, thinkingLevels, canTurnOff };
	return options.includes(on) ? onOff(canTurnOff) : undefined;
}

/** Runs `task` on every model, a few at a time. One failure skips one model. */
async function forEachModel(models: readonly CustomModel[], task: (model: CustomModel) => Promise<void>): Promise<void> {
	const queue = models.values();
	await Promise.all(Array.from({ length: LOOKUP_CONCURRENCY }, async () => {
		for (const model of queue) await task(model).catch(() => undefined);
	}));
}

const ollama: Lookup = async (ask, models, add) => {
	const running = ask("/api/ps").then((body) => new Map(list(body.models).map(record).map((row) => [row.model, tokens(row.context_length)])), () => undefined);
	await forEachModel(models, async (model) => {
		const show = await ask("/api/show", { model: model.id });
		// Versions before `thinking` was added report only that a model can think.
		const canThink = list(show.capabilities).includes("thinking");
		const details = show.thinking ? fromOptions(list(record(show.thinking).values), true, false) : canThink ? { reasoning: true } : undefined;
		// The model's maximum is deliberately not read: Ollama often runs it with less.
		add(model, { ...details, context: tokens(show.serving_context_length) ?? (await running)?.get(model.id) });
	});
};

/** The lookup for the server that wrote a `/models` list. Ollama puts the
 *  uploader's name in `owned_by`, and "library" for its own models. */
function lookupFor(rows: readonly unknown[]): Lookup | undefined {
	const owners = new Set(rows.map((row) => record(row).owned_by));
	if (owners.has("library")) return ollama;
	return undefined;
}

/** Fill in what a recognized local server left out of its `/models` list. What
 *  the list did say wins. Never throws: a failed or late lookup leaves the
 *  model as listed. */
export async function addLocalDetails(base: string, key: string | undefined, rows: readonly unknown[], models: readonly CustomModel[]): Promise<void> {
	const lookup = lookupFor(rows);
	if (!lookup) return;
	const root = base.replace(/\/v1$/, "");
	// A list that describes thinking is complete on its own, so don't mix the two.
	const described = new Set(models.filter((model) => model.thinkingLevels || model.canTurnOff !== undefined));
	const signal = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
	const ask: Ask = async (path, body) => {
		const res = await fetch(`${root}${path}`, {
			method: body ? "POST" : "GET",
			headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
			body: body && JSON.stringify(body),
			signal,
			// A redirect could pass the key to another host.
			redirect: "manual",
		});
		if (!res.ok) {
			await res.body?.cancel();
			throw new Error(`HTTP ${res.status}`);
		}
		return record(await readBoundedJson(res, LOOKUP_BODY_LIMIT));
	};
	await lookup(ask, models, (model, { context, ...thinking }) => {
		if (context) model.context ??= context;
		if (!described.has(model)) Object.assign(model, thinking);
	}).catch(() => undefined);
}
