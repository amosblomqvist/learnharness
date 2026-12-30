import type { Api, AssistantMessage, Message, Model, SimpleStreamOptions, StreamFunction, TranscriptContext } from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-responses";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { transformMessages } from "@earendil-works/pi-ai/api/transform-messages";
import { chatGPTAbortController, chatGPTScope, chatGPTScopeCurrent, chatGPTLease, chatGPTDenial } from "./chatgpt-bridge.ts";
import type { AdmissionScope, ChatGPTDispatchLifecycle } from "./chatgpt-request-cycle.ts";
import { capturePreparedBackgroundPayload } from "./background-capture.ts";
import { translateEn, type Translate } from "@/components/i18n";

export const CHATGPT_IMAGE_BYTE_BUDGET = 30 * 1024 * 1024;
const OMITTED_IMAGE_NOTE = "[Image omitted to stay within request size limit.]";

// THE EN MIRROR of settings.chatgpt.chatErrors.* — the ten chat-surface
// message forms chatGPTStreamError renders (the usage URL is baked into the
// usageLimit form, exactly as the cascade interpolates it). The regex cascade
// matches the EN input message (provider/transport text stays EN); only the
// OUTPUT is localized. messages/en.json must stay byte-identical to these
// forms — drift-guard pinned (tests/subscription-i18n.test.ts is the pattern).
export const CHATGPT_STREAM_ERRORS_EN: Record<"sizeLimit" | "usageLimit" | "permission" | "sessionExpired" | "backgroundOff" | "eligibility" | "cancelled" | "modelUnavailable" | "incomplete" | "failed", string> = {
	sizeLimit: "ChatGPT request exceeded the size limit (HTTP 413). Start a new session or use smaller images. No API-key fallback was used.",
	usageLimit: "ChatGPT plan usage limit reached. Manage usage at https://chatgpt.com/settings/usage. No API-key fallback was used.",
	permission: "ChatGPT plan permission is missing. Reconnect in Providers and authorize plan use. No API-key fallback was used.",
	sessionExpired: "Your ChatGPT session expired. Reconnect in Providers. No API-key fallback was used.",
	backgroundOff: "ChatGPT background use is off in this app. Enable Allow background use for all ChatGPT accounts in Providers to run this work. No API-key fallback was used.",
	eligibility: "This ChatGPT account or workspace does not permit this request. Check ChatGPT settings; reconnecting may not change eligibility.",
	cancelled: "ChatGPT request cancelled or connection closed. No API-key fallback was used.",
	modelUnavailable: "The selected model is unavailable for this ChatGPT account. Refresh Providers and explicitly choose an available model. No API-key fallback was used.",
	incomplete: "ChatGPT returned an incomplete response. Retry when ready; no API-key fallback was used.",
	failed: "ChatGPT request failed. Check your connection and ChatGPT usage, then retry. No API-key fallback was used.",
};

/** Map the raw ChatGPT stream failure onto the fixed user-facing form. The
 *  optional translate parameter defaults to EN (the no-provider test path);
 *  server callers inject the learner's locale (same contract as
 *  nativeSubscriptionError). */
export function chatGPTStreamError(message: string, translate: Translate = translateEn): string {
	if (/\b413\b|payload too large|request too large|entity too large|body too large|request_too_large/i.test(message)) return translate("settings.chatgpt.chatErrors.sizeLimit");
	if (/subscription_sharing_usage_limit_exceeded|quota|429/.test(message)) return translate("settings.chatgpt.chatErrors.usageLimit");
	if (/scope|authorization_context|permission/.test(message)) return translate("settings.chatgpt.chatErrors.permission");
	if (/expired|invalid_grant|401|invalid_user/.test(message)) return translate("settings.chatgpt.chatErrors.sessionExpired");
	if (/background|Background/.test(message)) return translate("settings.chatgpt.chatErrors.backgroundOff");
	if (/eligible|403/.test(message)) return translate("settings.chatgpt.chatErrors.eligibility");
	if (/cancel|abort|closed|disconnect/i.test(message)) return translate("settings.chatgpt.chatErrors.cancelled");
	if (/catalog|model/.test(message)) return translate("settings.chatgpt.chatErrors.modelUnavailable");
	if (/incomplete|terminal|interrupted|stop reason/.test(message)) return translate("settings.chatgpt.chatErrors.incomplete");
	return translate("settings.chatgpt.chatErrors.failed");
}

/** Restrict the body at the final payload seam, even if caller samplingParams add fields. */
export function chatGPTPayload(raw: unknown, selectedModelId: string): Record<string, unknown> {
	const payload = raw as Record<string, unknown>;
	const out: Record<string, unknown> = { model: selectedModelId, store: false, stream: true };
	for (const key of ["instructions", "reasoning", "include", "text", "tool_choice", "parallel_tool_calls", "prompt_cache_key"]) {
		if (payload[key] !== undefined) out[key] = payload[key];
	}
	if (!Array.isArray(payload.input)) throw new Error("ChatGPT requires stateless input history");
	out.input = payload.input.map((item) => item?.role === "system" ? { ...item, role: "developer" } : item);
	if (Array.isArray(payload.tools) && payload.tools.length) {
		if (payload.tools.some((tool) => tool.type !== "function" && tool.type !== "custom")) throw new Error("Unsupported ChatGPT tool capability");
		out.tools = [{ type: "namespace", name: "learnharness", description: "LearnHarness local learning tools", tools: payload.tools }];
	}
	return out;
}

/** Bound base64 image data (not the whole request) to a contiguous newest-first suffix.
 * Once an image does not fit, omit it and all older images, without altering saved history. */
export function trimChatGPTImagesToBudget(messages: Message[], maxBytes: number = CHATGPT_IMAGE_BYTE_BUDGET): Message[] {
	let usedBytes = 0;
	let budgetExceeded = false;
	let anyChanged = false;
	const out = messages.slice();
	for (let i = messages.length - 1; i >= 0; i--) {
		const msg = messages[i]!;
		if ((msg.role !== "user" && msg.role !== "toolResult") || !Array.isArray(msg.content)) continue;
		let msgChanged = false;
		const nextContent = msg.content.slice();
		for (let j = msg.content.length - 1; j >= 0; j--) {
			const block = msg.content[j]!;
			if (block.type !== "image") continue;
			const bytes = Buffer.byteLength(block.data, "utf8");
			if (!budgetExceeded && usedBytes + bytes <= maxBytes) {
				usedBytes += bytes;
				continue;
			}
			budgetExceeded = true;
			msgChanged = true;
			nextContent[j] = { type: "text", text: OMITTED_IMAGE_NOTE };
		}
		if (msgChanged) {
			anyChanged = true;
			out[i] = { ...msg, content: nextContent };
		}
	}
	return anyChanged ? out : messages;
}

/** Only ChatGPT history is translated. Mixed API-key history keeps its actual identity. */
export function chatGPTHistory(context: TranscriptContext, logicalModel: Model<Api>): TranscriptContext {
	// Apply Pi's normal foreign-model signature treatment BEFORE the alias
	// becomes openai, or real API-key turns could look like subscription turns.
	const messages = trimChatGPTImagesToBudget(transformMessages(context.messages, logicalModel))
		.map((m) => m.role === "assistant" && m.provider === "chatgpt" ? { ...m, provider: "openai" } : m);
	return { ...context, messages };
}
function empty(model: Model<Api>): AssistantMessage {
	return { role: "assistant", api: model.api, provider: "chatgpt", model: model.id, content: [], stopReason: "error", timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
}
export function chatGPTStream(background: () => boolean, lifecycle?: ChatGPTDispatchLifecycle, translate: Translate = translateEn): StreamFunction<Api, SimpleStreamOptions> {
	return (logicalModel, context, options) => {
		const output = new AssistantMessageEventStream();
		const purpose = background();
		const { controller, release } = chatGPTAbortController(purpose);
		const signal = options?.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
		void (async () => {
			let partial = empty(logicalModel);
			let completed = false;
			let failure = "";
			let scope: AdmissionScope | undefined;
			let committed = false;
			let terminal = false;
			const check = () => { if (signal.aborted || !scope || !chatGPTScopeCurrent(scope)) throw new Error("cancelled or catalog authority changed"); };
			try {
				if (logicalModel.provider !== "chatgpt") throw new Error("ChatGPT account catalog has no selected model");
				if (Object.keys(options?.headers ?? {}).some((key) => key.toLowerCase() === "authorization")) throw new Error("Authorization override is forbidden");
				scope = chatGPTScope(logicalModel.id);
				lifecycle?.captured(scope);
				const credentials = await chatGPTLease(scope, purpose);
				check();
				// NEVER dispatch through Models under openai: that would expose ambient API-key fallback.
				const transport: Model<"openai-responses"> = { ...logicalModel, api: "openai-responses", provider: "openai", baseUrl: "https://api.openai.com/v1", headers: undefined, samplingParams: undefined, compat: { ...logicalModel.compat, supportsDeveloperRole: true } };
				const delegate = options?.fetch ?? globalThis.fetch;
				const source = streamSimple(transport, chatGPTHistory(context, logicalModel), {
					...options,
					apiKey: credentials.accessToken,
					signal,
					maxRetries: 0,
					headers: { "OpenAI-Beta": null, ...options?.headers },
					fetch: (input, init) => {
						check();
						if (committed) throw new Error("ChatGPT does not retry admitted requests");
						lifecycle?.beforeDispatch(scope!);
						committed = true;
						return delegate(input, init);
					},
					onPayload: async (raw, model) => {
						const replacement = await options?.onPayload?.(raw, model);
						const payload = chatGPTPayload(replacement === undefined ? raw : replacement, logicalModel.id);
						check();
						capturePreparedBackgroundPayload(payload, logicalModel);
						return payload;
					},
					onProviderStreamEvent: async (raw, model) => {
						const event = raw as { type?: string; code?: string; error?: { code?: string }; response?: { error?: { code?: string }; status?: string } };
						if (event.type === "response.completed" && event.response?.status === "completed" && !event.response?.error) completed = true;
						if (["response.incomplete", "response.failed", "error"].includes(event.type ?? "") || event.response?.error) failure = event.code || event.error?.code || event.response?.error?.code || "incomplete terminal response";
						await options?.onProviderStreamEvent?.(raw, model);
					},
				});
				for await (const event of source) {
					const message = "partial" in event ? event.partial : event.type === "done" ? event.message : event.error;
					// Copy the message, not its tool/reasoning blocks: IDs/signatures remain byte-for-byte intact.
					partial = { ...message, provider: "chatgpt" };
					if (event.type === "done") {
						if (!completed || failure) throw new Error(failure || "missing terminal response.completed");
						terminal = true;
						output.push({ ...event, message: partial });
					} else if (event.type === "error") {
						throw new Error(failure || event.error.errorMessage || "ChatGPT stream error");
					} else output.push({ ...event, partial });
				}
			} catch (err) {
				if (terminal) return;
				if (!committed) lifecycle?.noDispatch(await chatGPTDenial(scope, controller, options?.signal?.aborted === true, purpose));
				partial = { ...partial, stopReason: signal.aborted ? "aborted" : "error", errorMessage: chatGPTStreamError(err instanceof Error ? err.message : "", translate) };
				output.push({ type: "error", reason: partial.stopReason as "error" | "aborted", error: partial });
			} finally { release(); output.end(); }
		})();
		return output;
	};
}
