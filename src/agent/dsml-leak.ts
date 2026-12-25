import type { AssistantMessage, TranscriptContext } from "@earendil-works/pi-ai";

/**
 * DeepSeek's native tool-call markup (issue #208): V3.2 wraps calls in
 * `<｜DSML｜function_calls>`, V4 in `<｜DSML｜tool_calls>`, both with
 * `<｜DSML｜invoke>` and `<｜DSML｜parameter>` inside. When the provider
 * fails to parse a call, the markup arrives as plain assistant text. The
 * full-width bars are special-token text, so prose that mentions ordinary
 * tags never matches.
 */
const DSML_TAG = /<\/?｜DSML｜[^>\n]*>?/g;

export const DSML_TOOL_CALL_REMINDER =
	"[TOOL CALL NOT RUN] — your last response wrote a tool call as text markup, so no tool ran and the learner did not see that part. Make the call through the tool interface now.";

/** The text without the span from its first to its last DSML tag, or
 *  undefined when it has none. A malformed block may lack its opening tags. */
export function stripDsmlToolCalls(text: string): string | undefined {
	const tags = [...text.matchAll(DSML_TAG)];
	if (tags.length === 0) return undefined;
	const first = tags[0]!, last = tags.at(-1)!;
	return (text.slice(0, first.index) + text.slice(last.index + last[0].length)).trim();
}

function stripDsmlFromMessage(message: AssistantMessage): AssistantMessage | undefined {
	let changed = false;
	const content = message.content.flatMap((block): AssistantMessage["content"] => {
		if (block.type !== "text") return [block];
		const text = stripDsmlToolCalls(block.text);
		if (text === undefined) return [block];
		changed = true;
		return text ? [{ ...block, text }] : [];
	});
	return changed ? { ...message, content } : undefined;
}

/**
 * Run-local: the first response with leaked markup is saved without it and
 * the run continues once, with the reminder appended to that one request
 * only (never to the record). A repeat after the nudge is left as is.
 */
export function makeDsmlGuard() {
	let leaked = false, nudged = false, remind = false;
	return {
		normalize(message: AssistantMessage): AssistantMessage {
			if (leaked) return message;
			const stripped = stripDsmlFromMessage(message);
			if (!stripped) return message;
			leaked = true;
			return stripped;
		},
		finishTurn(): { action: "continue" } | undefined {
			if (!leaked || nudged) return undefined;
			nudged = remind = true;
			return { action: "continue" };
		},
		context(context: TranscriptContext): TranscriptContext {
			if (!remind) return context;
			remind = false;
			return { ...context, messages: [...context.messages, { role: "user", content: DSML_TOOL_CALL_REMINDER, timestamp: Date.now() }] };
		},
	};
}

export type DsmlGuard = ReturnType<typeof makeDsmlGuard>;
