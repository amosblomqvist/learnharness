import type { Usage } from "@earendil-works/pi-ai";

export type CliUsage = Partial<Pick<Usage, "input" | "output" | "cacheRead" | "cacheWrite" | "cacheWrite1h">>;

export type CliStopDetails = {
	category?: string;
	explanation?: string;
};

export type CliBlock =
	| { type: "text"; text?: string }
	| { type: "thinking"; thinking?: string }
	| { type: "toolUse"; id: string; name: string };

export type CliEvent =
	| { type: "messageStart"; usage: CliUsage }
	| { type: "blockStart"; index: number; block: CliBlock }
	| { type: "textDelta"; index: number; text: string }
	| { type: "thinkingDelta"; index: number; thinking: string }
	| { type: "toolInputDelta"; index: number; partialJson: string }
	| { type: "blockStop"; index: number }
	| { type: "messageDelta"; stopReason: string | null; stopDetails?: CliStopDetails; usage: CliUsage }
	| { type: "messageStop" }
	/** The CLI gave up on a partial response; a retried message, an error or a non-streamed answer follows. */
	| { type: "messageAbandoned" }
	| { type: "assistantError"; error: string; text: string }
	| { type: "assistantRefusal"; stopDetails?: CliStopDetails }
	| { type: "resultError"; text: string }
	| { type: "resultSuccess" }
	| { type: "toolResults"; ids: string[] };

type RawUsage = {
	input_tokens?: number | null;
	output_tokens?: number | null;
	cache_read_input_tokens?: number | null;
	cache_creation_input_tokens?: number | null;
	/** The write total split by retention; one-hour writes are priced higher. */
	cache_creation?: RawCacheCreation | null;
	/** message_delta reports the split here, per model call, not at the top level. */
	iterations?: { cache_creation?: RawCacheCreation | null }[] | null;
};

type RawCacheCreation = { ephemeral_1h_input_tokens?: number | null };

type RawContentBlock = { type: string; id?: string; name?: string; text?: string; thinking?: string };

type RawStopDetails = {
	type?: string;
	category?: string | null;
	explanation?: string | null;
};

type RawDelta = {
	type?: string;
	text?: string;
	thinking?: string;
	partial_json?: string;
	stop_reason?: string | null;
	stop_details?: RawStopDetails | null;
};

type RawStreamEvent = {
	type: string;
	index?: number;
	message?: { usage?: RawUsage };
	content_block?: RawContentBlock;
	delta?: RawDelta;
	usage?: RawUsage;
};

type RawCliLine = {
	type?: string;
	event?: RawStreamEvent;
	error?: string | null;
	message?: {
		content?: { type: string; text?: string; tool_use_id?: string }[];
		stop_reason?: string | null;
		stop_details?: RawStopDetails | null;
	};
	is_error?: boolean;
	result?: string;
	subtype?: string;
	errors?: string[];
	abandoned_blocks?: object;
};

function toUsage(raw: RawUsage): CliUsage {
	const usage: CliUsage = {};

	if (typeof raw.input_tokens === "number") usage.input = raw.input_tokens;
	if (typeof raw.output_tokens === "number") usage.output = raw.output_tokens;
	if (typeof raw.cache_read_input_tokens === "number") usage.cacheRead = raw.cache_read_input_tokens;
	if (typeof raw.cache_creation_input_tokens === "number") usage.cacheWrite = raw.cache_creation_input_tokens;
	const splits = raw.cache_creation ? [raw.cache_creation] : Array.isArray(raw.iterations) ? raw.iterations.map((iteration) => iteration?.cache_creation) : [];
	const longWrites = splits.map((split) => split?.ephemeral_1h_input_tokens);
	if (longWrites.length > 0 && longWrites.every((tokens) => typeof tokens === "number")) usage.cacheWrite1h = longWrites.reduce<number>((sum, tokens) => sum + (tokens ?? 0), 0);

	return usage;
}

function toStopDetails(raw: RawStopDetails | null | undefined): CliStopDetails | undefined {
	if (typeof raw !== "object" || raw === null) return undefined;

	const category = typeof raw.category === "string" ? raw.category.trim() : "";
	const explanation = typeof raw.explanation === "string" ? raw.explanation.trim() : "";
	if (!category && !explanation) return undefined;

	const details: CliStopDetails = {};
	if (category) details.category = category;
	if (explanation) details.explanation = explanation;
	return details;
}

function toBlock(raw: RawContentBlock): CliBlock | null {
	switch (raw.type) {
		case "text":
			return typeof raw.text === "string" && raw.text.length > 0
				? { type: "text", text: raw.text }
				: { type: "text" };

		case "thinking":
			return typeof raw.thinking === "string" && raw.thinking.length > 0
				? { type: "thinking", thinking: raw.thinking }
				: { type: "thinking" };

		case "tool_use":
			if (typeof raw.id !== "string" || typeof raw.name !== "string") return null;
			return { type: "toolUse", id: raw.id, name: raw.name };

		default:
			return null;
	}
}

function parseDelta(index: number, delta: RawDelta): CliEvent | null {
	switch (delta.type) {
		case "text_delta":
			if (typeof delta.text !== "string") return null;
			return { type: "textDelta", index, text: delta.text };

		case "thinking_delta":
			if (typeof delta.thinking !== "string") return null;
			return { type: "thinkingDelta", index, thinking: delta.thinking };

		case "input_json_delta":
			if (typeof delta.partial_json !== "string") return null;
			return { type: "toolInputDelta", index, partialJson: delta.partial_json };

		default:
			return null;
	}
}

function parseBlockEvent(index: number, event: RawStreamEvent): CliEvent | null {
	switch (event.type) {
		case "content_block_start": {
			if (!event.content_block) return null;

			const block = toBlock(event.content_block);
			return block ? { type: "blockStart", index, block } : null;
		}

		case "content_block_delta":
			return event.delta ? parseDelta(index, event.delta) : null;

		case "content_block_stop":
			return { type: "blockStop", index };

		default:
			return null;
	}
}

function parseStreamEvent(event: RawStreamEvent): CliEvent | null {
	switch (event.type) {
		case "message_start":
			return { type: "messageStart", usage: toUsage(event.message?.usage ?? {}) };

		case "message_delta": {
			const stopReason = event.delta?.stop_reason ?? null;
			const stopDetails = toStopDetails(event.delta?.stop_details);
			return {
				type: "messageDelta",
				stopReason,
				...(stopDetails ? { stopDetails } : {}),
				usage: toUsage(event.usage ?? {}),
			};
		}

		case "message_stop":
			return { type: "messageStop" };

		default:
			return event.index === undefined ? null : parseBlockEvent(event.index, event);
	}
}

function getText(line: RawCliLine): string {
	const blocks = Array.isArray(line.message?.content) ? line.message.content : [];
	const texts = blocks.flatMap((block) => (block.type === "text" && block.text ? [block.text] : []));

	return texts.join("\n");
}

function getResultErrorText(line: RawCliLine): string {
	if (line.result) return line.result;
	if (line.errors?.length) return line.errors.join("\n");
	return `claude CLI failed: ${line.subtype ?? "unknown error"}`;
}

export function parseCliLine(text: string): CliEvent | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return null;
	}

	if (typeof parsed !== "object" || parsed === null) return null;

	const line = parsed as RawCliLine;

	switch (line.type) {
		case "stream_event":
			// The CLI closes a stream it is about to retry with a synthetic message_stop marked this way.
			if (line.event?.type === "message_stop" && line.abandoned_blocks) return { type: "messageAbandoned" };
			return line.event ? parseStreamEvent(line.event) : null;

		case "assistant": {
			if (typeof line.error === "string") return { type: "assistantError", error: line.error, text: getText(line) };
			if (line.message?.stop_reason !== "refusal") return null;
			const stopDetails = toStopDetails(line.message.stop_details);
			return stopDetails ? { type: "assistantRefusal", stopDetails } : { type: "assistantRefusal" };
		}

		case "user": {
			const blocks = Array.isArray(line.message?.content) ? line.message.content : [];
			const ids = blocks.flatMap((block) => block.type === "tool_result" && typeof block.tool_use_id === "string" ? [block.tool_use_id] : []);
			return ids.length ? { type: "toolResults", ids } : null;
		}

		case "result":
			if (line.is_error !== true) return { type: "resultSuccess" };
			return { type: "resultError", text: getResultErrorText(line) };

		default:
			return null;
	}
}
