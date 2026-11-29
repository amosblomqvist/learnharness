/** Claude by default (Just Learn Things): the setup prefills every unset
 *  model slot with a Claude model, and model/provider menus list Claude
 *  first. Claude Code (your Claude plan, through the CLI) wins over the
 *  Anthropic API (pay per token) when both are available. Saved choices
 *  always win over these defaults. */
import { CLAUDE_CODE_PROVIDER, type ModelCatalogEntry, type ModelSlotName } from "@/src/core";

export const CLAUDE_PROVIDERS: readonly string[] = [CLAUDE_CODE_PROVIDER, "anthropic"];

/** 0 for Claude Code, 1 for Anthropic, 2 for everything else. */
export function claudeRank(provider: string): number {
	const i = CLAUDE_PROVIDERS.indexOf(provider);
	return i < 0 ? CLAUDE_PROVIDERS.length : i;
}

const FAMILY: Record<ModelSlotName, string> = { strong: "opus", cheap: "haiku", vision: "sonnet" };

/** "claude-opus-5-5" → [5, 5]; dated snapshots ("-20251001") are not versions. */
function version(id: string): number[] {
	return (id.match(/\d+/g) ?? []).filter((n) => n.length < 8).map(Number);
}

function newer(a: ModelCatalogEntry, b: ModelCatalogEntry): number {
	const va = version(a.id), vb = version(b.id);
	for (let i = 0; i < Math.max(va.length, vb.length); i++) {
		const d = (vb[i] ?? 0) - (va[i] ?? 0);
		if (d) return d;
	}
	return a.id.length - b.id.length; // the undated alias over its snapshot
}

/** Each slot's default: the newest model of its family (Main → Opus,
 *  Light → Haiku, Vision → Sonnet, which must read images) from the
 *  first Claude provider that has one. */
export function claudeDefaults(models: readonly ModelCatalogEntry[]): Partial<Record<ModelSlotName, ModelCatalogEntry>> {
	const out: Partial<Record<ModelSlotName, ModelCatalogEntry>> = {};
	for (const slot of Object.keys(FAMILY) as ModelSlotName[]) {
		for (const provider of CLAUDE_PROVIDERS) {
			const pick = models
				.filter((m) => m.provider === provider && m.id.toLowerCase().includes(FAMILY[slot]))
				.filter((m) => slot !== "vision" || m.input.includes("image"))
				.sort(newer)[0];
			if (pick) { out[slot] = pick; break; }
		}
	}
	return out;
}
