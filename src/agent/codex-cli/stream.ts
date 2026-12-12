import type { Api, AssistantMessage, Model, SimpleStreamOptions, StreamFunction, TranscriptContext } from "@earendil-works/pi-ai";
import { streamSimple as codexStreamSimple } from "@earendil-works/pi-ai/api/openai-codex-responses";
import { transformMessages } from "@earendil-works/pi-ai/api/transform-messages";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { resolveCodexAccessToken, type CodexAuthDeps } from "./auth.ts";
import { CODEX_CLI_PROVIDER } from "./constants.ts";

const ZERO_COST = Object.freeze({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 });

function emptyErrorMessage(model: Model<Api>, stopReason: "error" | "aborted", errorMessage: string): AssistantMessage {
	return {
		role: "assistant",
		api: model.api,
		provider: CODEX_CLI_PROVIDER,
		model: model.id,
		content: [],
		stopReason,
		errorMessage,
		timestamp: Date.now(),
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...ZERO_COST } },
	};
}

/** Translate codex-cli history entries to openai-codex so Codex Responses preserves tool calls & reasoning signatures. */
export function codexCliHistory(context: TranscriptContext, logicalModel: Model<Api>): TranscriptContext {
	const messages = transformMessages(context.messages, logicalModel).map((m) =>
		m.role === "assistant" && m.provider === CODEX_CLI_PROVIDER ? { ...m, provider: "openai-codex" } : m,
	);
	return { ...context, messages };
}

function projectMessage(message: AssistantMessage): AssistantMessage {
	return {
		...message,
		provider: CODEX_CLI_PROVIDER,
		usage: {
			...message.usage,
			cost: { ...ZERO_COST },
		},
	};
}

function isAuthExpiryError(message: string | undefined): boolean {
	if (!message) return false;
	return /\b401\b|unauthorized|token.*expired|invalid_token|invalid_grant/i.test(message);
}

export function createCodexCliStreamFunction(
	deps: {
		resolveToken?: (opts?: { forceRefresh?: boolean; signal?: AbortSignal }) => Promise<string>;
		streamTransport?: typeof codexStreamSimple;
	} & CodexAuthDeps = {},
): StreamFunction<Api, SimpleStreamOptions> {
	const getToken = deps.resolveToken ?? ((opts) => resolveCodexAccessToken({ ...deps, ...opts }));
	const transportStream = deps.streamTransport ?? codexStreamSimple;

	return (logicalModel, context, options) => {
		const output = new AssistantMessageEventStream();
		const signal = options?.signal;

		void (async () => {
			let emittedVisible = false;
			let terminal = false;
			const runOnce = async (forceRefresh: boolean): Promise<"done" | "retry-auth"> => {
				const accessToken = await getToken({ forceRefresh, signal });
				const transportModel: Model<"openai-codex-responses"> = {
					...(logicalModel as Model<"openai-codex-responses">),
					api: "openai-codex-responses",
					provider: "openai-codex",
					baseUrl: logicalModel.baseUrl || "https://chatgpt.com/backend-api",
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				};
				const source = transportStream(transportModel, codexCliHistory(context, logicalModel), {
					...options,
					apiKey: accessToken,
				});
				for await (const event of source) {
					if (event.type === "done") {
						terminal = true;
						output.push({ ...event, message: projectMessage(event.message) });
						return "done";
					}
					if (event.type === "error") {
						const errMsg = event.error.errorMessage || "Codex OAuth request failed.";
						if (!forceRefresh && !emittedVisible && !signal?.aborted && isAuthExpiryError(errMsg)) {
							return "retry-auth";
						}
						terminal = true;
						output.push({ ...event, error: projectMessage(event.error) });
						return "done";
					}
					if (event.type === "text_delta" || event.type === "thinking_delta" || event.type === "toolcall_start") {
						emittedVisible = true;
					}
					output.push({ ...event, partial: projectMessage(event.partial) });
				}
				return "done";
			};

			try {
				const first = await runOnce(false);
				if (first === "retry-auth") {
					await runOnce(true);
				}
			} catch (err) {
				if (!terminal) {
					const aborted = signal?.aborted === true;
					const msg = err instanceof Error && err.message ? err.message : "Codex OAuth request failed.";
					const failed = emptyErrorMessage(logicalModel, aborted ? "aborted" : "error", aborted ? "Aborted" : msg);
					output.push({ type: "error", reason: aborted ? "aborted" : "error", error: failed });
				}
			} finally {
				output.end();
			}
		})();

		return output;
	};
}

export const streamCodexCli = createCodexCliStreamFunction();
