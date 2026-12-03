/**
 * The engine for a one-shot model call on a configured role's slot (the
 * session title today): resolve the role's spec, refuse honestly when no
 * model or key is ready, and build the pi engine with the money gate that
 * subscription connections need. Refusals come back as the same 503
 * envelopes the other model surfaces return, so a caller maps them without
 * inventing new shapes.
 */

import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { ModelRole } from "../../config.ts";
import { piEngineForSpec, type PiEngine } from "../agent/models.ts";
import { connectionBackgroundAllowed as subscriptionBackgroundAllowed, isSubscriptionProvider } from "../agent/subscription-connections.ts";
import { CLAUDE_CODE_PROVIDER } from "../core/contracts/claude-code.ts";
import { resolveRoleSpec } from "../core/settings-resolution.ts";
import { modelsNotConfigured, providerKeyMissing, ROLE_SLOT, type ModelsNotConfigured, type ProviderKeyMissing } from "../core/settings.ts";
import { providerKeyPresent } from "./keys.ts";
import { refreshConnectionCatalog } from "./model-catalog.ts";
import { stores } from "./stores.ts";

/** Fresh check only at new background-run admission; never cancel a run
 * already in progress when the opt-in is switched off. */
export function connectionBackgroundAllowed(provider: string): boolean {
	return subscriptionBackgroundAllowed(provider) && (provider !== CLAUDE_CODE_PROVIDER || providerKeyPresent(provider));
}

export type RoleEngineRefusal = ModelsNotConfigured | ProviderKeyMissing | { error: string; code: "background_use_off" | "model_unavailable" };

export type RoleEngineResult =
	| { ok: true; engine: PiEngine; modelId: string; /** False once a subscription connection declined a request: that call was not billed. */ usageAdmitted: () => boolean }
	| { ok: false; status: 503; body: RoleEngineRefusal };

export async function resolveRoleEngine(
	role: ModelRole,
	opts: { purpose: "foreground" | "background"; thinkingLevel?: ThinkingLevel },
): Promise<RoleEngineResult> {
	const slot = ROLE_SLOT[role];
	const spec = resolveRoleSpec(role, stores.settingsStore.readSettings());
	if (!spec) return { ok: false, status: 503, body: modelsNotConfigured([slot]) };
	if (isSubscriptionProvider(spec.provider)) await refreshConnectionCatalog(spec.provider);
	if (!providerKeyPresent(spec.provider)) return { ok: false, status: 503, body: providerKeyMissing(spec.provider, [slot]) };
	const background = opts.purpose === "background";
	if (background && !connectionBackgroundAllowed(spec.provider)) {
		return { ok: false, status: 503, body: { error: "Background use is not allowed for this connection.", code: "background_use_off" } };
	}
	try {
		let denied = false;
		const engine = piEngineForSpec(
			{ ...spec, thinkingLevel: opts.thinkingLevel ?? spec.thinkingLevel },
			background,
			{ captured() {}, beforeDispatch() {}, noDispatch() { denied = true; } },
			() => stores.settingsStore.readSettings()?.models?.[slot]?.cacheRetention,
		);
		return { ok: true, engine, modelId: `${engine.model.provider}:${engine.model.id}`, usageAdmitted: () => !denied };
	} catch {
		return { ok: false, status: 503, body: { error: "The selected model is unavailable.", code: "model_unavailable" } };
	}
}
