// Defined here, not in the server catalog, so client components never import server code.
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { BackgroundModelRole, ModelSlotName, ModelSlot } from "../settings.ts";

/** Costs are USD per 1M tokens. */
export interface ModelCatalogEntry {
	id: string;
	name: string;
	provider: string;
	reasoning: boolean;
	input: ("text" | "image")[];
	supportedLevels: ThinkingLevel[];
	/** Null when LearnHarness cannot estimate prices for this connection. */
	cost: { input: number; output: number; cacheRead: number; cacheWrite: number } | null;
	/** Null for native CLI aliases whose effective limits are session-specific. */
	contextWindow: number | null;
	maxTokens: number | null;
}

/** Resolved from the strong slot. An omitted thinking level is picked from the host's preference at engine build. */
export interface CatalogDefaults {
	model: { provider: string; id: string };
	thinkingLevel?: ThinkingLevel;
}

/** Role override, then its tier slot. Null means no model, so that role's work is unavailable (no fallback model). */
export type RolePins = Record<
	BackgroundModelRole,
	{ model: { provider: string; id: string }; thinkingLevel?: ThinkingLevel } | null
>;

/** Null means that tier has no model. */
export type SlotPins = Record<ModelSlotName, (ModelSlot & { model: { provider: string; id: string } }) | null>;

export interface ModelCatalogResponse {
	models: ModelCatalogEntry[];
	/** Null when no default model is configured. */
	defaults: CatalogDefaults | null;
	rolePins: RolePins;
	/** Per-role overrides are in rolePins, not here. */
	slots: SlotPins;
	/** Includes disconnected providers; a row does not imply the provider has selectable models. */
	providers: CatalogProvider[];
}

export type ModelCatalogRefreshOutcome = "updated" | "unchanged" | "no-providers";

export interface ModelCatalogRefreshResponse {
	outcome: ModelCatalogRefreshOutcome;
	catalog: ModelCatalogResponse;
}

export interface CatalogProvider {
	id: string;
	/** Empty for subscription/native CLI routes. */
	envVar: string;
	/** Local availability, not a remote health check; keyless custom connections can be true without a key. */
	keyPresent: boolean;
}