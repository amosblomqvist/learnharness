import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { ModelSlotName, ModelsSettings } from "@/src/core";

// Apart from agent-section so the model pill doesn't pull the whole settings dialog into every page.

/** Empty model = no override (factory pin); empty thinking = the tier's resolved
 *  level. The two fields are independent. */
export function composeSlotModel(
	models: ModelsSettings | undefined,
	slot: ModelSlotName,
	provider: string,
	id: string,
	thinking: string,
): ModelsSettings {
	const prev = models?.[slot];
	const next = { ...models };
	if (!provider && !id && !thinking) {
		delete next[slot];
		return next;
	}
	next[slot] = {
		...(prev?.cacheRetention !== undefined ? { cacheRetention: prev.cacheRetention } : {}),
		...(provider && id ? { model: { provider, id } } : prev?.model ? { model: prev.model } : {}),
		...(thinking ? { thinkingLevel: thinking as ThinkingLevel } : {}),
	};
	return next;
}
