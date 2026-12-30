import { normalizeContext, type Api, type AssistantMessage, type Model, type Provider, type SimpleStreamOptions, type StreamFunction, type TranscriptContext } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { transformMessages } from "@earendil-works/pi-ai/api/transform-messages";
import { NATIVE_SUBSCRIPTIONS, type NativeSubscriptionScope } from "../core/contracts/subscriptions.ts";
import { nativeSubscriptionId, nativeSubscriptionBackgroundAllowed, subscriptionScope, subscriptionScopeCurrent, subscriptionAdmissionScope, subscriptionLease, subscriptionAbortController, subscriptionDenial } from "./subscription-bridge.ts";
import { markUnadmittedUsage, type SubscriptionDispatchLifecycle } from "./subscription-request-cycle.ts";
import { capturePreparedBackgroundPayload } from "./background-capture.ts";
import { translateEn, type Translate } from "@/components/i18n";

// THE EN MIRROR of settings.subscriptions.chatErrors.* — the six chat-surface
// message forms nativeSubscriptionError renders ({label} interpolation + the
// baked "No API-key fallback was used." suffix). The regex cascade matches the
// EN input message (lease/transport text stays EN); only the OUTPUT is
// localized. messages/en.json must stay byte-identical to these forms —
// drift-guard pinned.
export const SUBSCRIPTION_CHAT_ERRORS_EN: Record<"background" | "quota" | "refresh" | "cancelled" | "catalog" | "failed", string> = {
	background: "{label} background use is off in this app. Enable it in Providers to run this work. No API-key fallback was used.",
	quota: "{label} usage limit reached. Check your provider account and try again later. No API-key fallback was used.",
	refresh: "{label} authorization could not be refreshed. Retry or reconnect in Providers. No API-key fallback was used.",
	cancelled: "{label} request cancelled or connection closed. No API-key fallback was used.",
	catalog: "The selected {label} model or connection is unavailable. Refresh Providers and explicitly choose an available model. No API-key fallback was used.",
	failed: "{label} request failed. Check the connection, account access and provider limits, then retry. No API-key fallback was used.",
};
export function nativeSubscriptionError(provider: string, message: string, translate: Translate = translateEn): string {
	const label = NATIVE_SUBSCRIPTIONS.find((p) => p.logicalId === provider)?.label ?? "Subscription";
	if (/background/i.test(message)) return translate("settings.subscriptions.chatErrors.background", { label });
	if (/quota|429|limit/i.test(message)) return translate("settings.subscriptions.chatErrors.quota", { label });
	if (/expired|invalid_grant|401|refresh/i.test(message)) return translate("settings.subscriptions.chatErrors.refresh", { label });
	if (/cancel|abort|closed|disconnect/i.test(message)) return translate("settings.subscriptions.chatErrors.cancelled", { label });
	if (/catalog|model|stale|changed/i.test(message)) return translate("settings.subscriptions.chatErrors.catalog", { label });
	return translate("settings.subscriptions.chatErrors.failed", { label });
}
export function subscriptionHistory(context: TranscriptContext, logical: Model<Api>, nativeId: string): TranscriptContext {
	const messages = transformMessages(context.messages, logical);
	return { ...context, messages: messages.map((message) => message.role === "assistant" && message.provider === logical.provider ? { ...message, provider: nativeId } : message) };
}
function empty(model: Model<Api>): AssistantMessage {
	return { role: "assistant", api: model.api, provider: model.provider, model: model.id, content: [], stopReason: "error", timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
}
/** Direct native provider dispatch bypasses Models' ambient credential resolution entirely. */
export function nativeSubscriptionStream(provider: Provider, background: () => boolean, lifecycle?: SubscriptionDispatchLifecycle, translate: Translate = translateEn): StreamFunction<Api, SimpleStreamOptions> {
	return (logicalModel, context, options) => {
		const output = new AssistantMessageEventStream();
		const nativeId = nativeSubscriptionId(logicalModel.provider);
		if (!nativeId || provider.id !== nativeId) {
			const error = { ...empty(logicalModel), errorMessage: nativeSubscriptionError(logicalModel.provider, "model unavailable", translate) }; markUnadmittedUsage(error.usage); lifecycle?.noDispatch("other");
			output.push({ type: "error", reason: "error", error }); output.end(); return output;
		}
		const purpose = background();
		const { controller, release } = subscriptionAbortController(nativeId, purpose);
		const signal = options?.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
		void (async () => {
			let partial = empty(logicalModel), scope: NativeSubscriptionScope | undefined;
			let committed = false, terminal = false;
			const check = () => {
				if (signal.aborted || !scope || !subscriptionScopeCurrent(scope)) throw new Error("cancelled or connection changed");
				if (purpose && !nativeSubscriptionBackgroundAllowed(nativeId)) throw new Error("background use disabled");
			};
			try {
				if (Object.keys(options?.headers ?? {}).some((key) => ["authorization", "x-api-key", "api-key", "host"].includes(key.toLowerCase()))) throw new Error("Authorization override forbidden");
				scope = subscriptionScope(nativeId, logicalModel.id); lifecycle?.captured(subscriptionAdmissionScope(scope));
				const auth = await subscriptionLease(scope, purpose); check();
				const authKeys = new Set(Object.keys(auth.headers ?? {}).map((key) => key.toLowerCase()));
				if (Object.keys(options?.headers ?? {}).some((key) => authKeys.has(key.toLowerCase()))) throw new Error("Authorization override forbidden");
				const nativeModel = provider.getModels().find((model) => model.id === logicalModel.id && model.api === logicalModel.api);
				if (!nativeModel) throw new Error("Native model unavailable");
				const transport = { ...nativeModel, ...(auth.baseUrl ? { baseUrl: auth.baseUrl } : {}) };
				const fetch = options?.fetch ?? globalThis.fetch;
				const source = provider.streamSimple(transport, subscriptionHistory(normalizeContext(context), logicalModel, nativeId), {
					...options, apiKey: auth.apiKey, headers: { ...options?.headers, ...auth.headers }, signal, maxRetries: 0,
					fetch: (input, init) => {
						check(); if (committed) throw new Error("Subscription requests do not retry after dispatch");
						lifecycle?.beforeDispatch(subscriptionAdmissionScope(scope!)); committed = true; return fetch(input, init);
					},
					onPayload: async (raw, model) => {
						const replacement = await options?.onPayload?.(raw, model); check();
						if (replacement === undefined) {
							capturePreparedBackgroundPayload(raw, logicalModel);
							return raw;
						}
						if (!replacement || typeof replacement !== "object" || Array.isArray(replacement)) throw new Error("Invalid model payload override");
						const payload = { ...replacement, model: (raw as { model: string }).model };
						capturePreparedBackgroundPayload(payload, logicalModel);
						return payload;
					},
				});
				for await (const event of source) {
					check();
					const message = "partial" in event ? event.partial : event.type === "done" ? event.message : event.error;
					partial = { ...message, provider: logicalModel.provider };
					if (event.type === "error") throw new Error(event.error.errorMessage ?? "Native stream failed");
					if (event.type === "done") { if (!terminal) { terminal = true; output.push({ ...event, message: partial }); } }
					else if (!terminal) output.push({ ...event, partial });
				}
				if (!terminal) throw new Error("Native stream ended without a terminal response");
			} catch (error) {
				if (terminal) return;
				if (!committed) { markUnadmittedUsage(partial.usage); lifecycle?.noDispatch(await subscriptionDenial(scope, controller, options?.signal?.aborted === true, purpose)); }
				partial = { ...partial, stopReason: signal.aborted ? "aborted" : "error", errorMessage: nativeSubscriptionError(logicalModel.provider, error instanceof Error ? error.message : "", translate) };
				output.push({ type: "error", reason: partial.stopReason as "error" | "aborted", error: partial });
			} finally { release(); output.end(); }
		})();
		return output;
	};
}
