/**
 * Unavailable conversation models: the refusal code, the learner-facing
 * wording, and which provider errors mean the model itself was rejected.
 */
import { AUTH_PROVIDER_KEYS, CUSTOM_PROVIDER } from "./auth-keys.ts";
import { ANTIGRAVITY_PROVIDER } from "./contracts/antigravity.ts";
import { CLAUDE_CODE_PROVIDER } from "./contracts/claude-code.ts";
import { isSubscriptionModel, subscriptionLabel } from "./prices.ts";

/** Discriminates the turn gate's 503 for a saved model the host can't run. */
export const MODEL_UNAVAILABLE_CODE = "model_unavailable" as const;

export function modelProviderLabel(provider: string): string {
	if (provider === CLAUDE_CODE_PROVIDER) return "Claude Code";
	if (provider === ANTIGRAVITY_PROVIDER) return "Antigravity";
	if (provider === CUSTOM_PROVIDER.id) return "your custom endpoint";
	return subscriptionLabel(`${provider}:`) ?? AUTH_PROVIDER_KEYS.find((p) => p.id === provider)?.label ?? provider;
}

const shortModel = (id: string) => id.slice(id.lastIndexOf("/") + 1);

export function modelUnavailableText(provider: string, id: string): string {
	const label = modelProviderLabel(provider);
	const where = isSubscriptionModel(`${provider}:${id}`) ? `on your ${label} account` : `from ${label}`;
	return `${shortModel(id)} isn't available ${where}. Choose another model to continue.`;
}

export function modelDisconnectedText(provider: string, id: string): string {
	return `${shortModel(id)} needs ${modelProviderLabel(provider)}, which isn't connected. Reconnect it or choose another model.`;
}

/** Only errors which name the model as the problem. Anything less certain
 * keeps the provider's own message, without advice to change models. */
const MODEL_REJECTIONS = [
	/^The selected (.+ )?model is unavailable/,
	/model_not_(found|supported)/i,
	/\bmodels?\b[^\n]{0,120}\b(does not exist|not found|is not supported|has been (deprecated|decommissioned|retired))/i,
	/not_found_error[^\n]*"model:/i,
	/is not a valid model id/i,
	/issue with the selected model/i,
];

export function isModelRejection(error: string | undefined): boolean {
	return !!error && MODEL_REJECTIONS.some((pattern) => pattern.test(error));
}
