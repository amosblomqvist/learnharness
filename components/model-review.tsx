"use client";

import { useEffect, useState } from "react";
import { CLAUDE_CODE_PROVIDER, MODEL_SLOTS, modelProviderLabel, type ModelCatalogHttpResponse, type ModelsSettings } from "@/src/core";
import { useModelCatalog } from "@/components/model-catalog";
import { savedSlotsConfigured } from "@/components/setup-cta";
import { SetupDialog } from "@/components/setup-dialog";
import { useNewProviders } from "@/components/new-providers";
import { Button } from "@/components/ui/button";

const list = (names: readonly string[]) =>
	names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** "Strong and Cheap use ChatGPT", one phrase per provider. */
function slotUse(slots: ModelCatalogHttpResponse["slots"], include: (provider: string) => boolean, still = false): string[] {
	const byProvider = new Map<string, string[]>();
	for (const slot of MODEL_SLOTS) {
		const provider = slots[slot]?.model.provider;
		if (provider && include(provider)) byProvider.set(provider, [...byProvider.get(provider) ?? [], slot[0]!.toUpperCase() + slot.slice(1)]);
	}
	return [...byProvider].map(([provider, names]) =>
		`${list(names)} ${still ? "still " : ""}${names.length === 1 ? "uses" : "use"} ${modelProviderLabel(provider)}`);
}

/** Claude Code is only known to be on and installed, not signed in. */
function addedText(added: readonly string[]): string {
	const connected = added.filter((id) => id !== CLAUDE_CODE_PROVIDER);
	return [
		...(connected.length ? [`${list(connected.map(modelProviderLabel))} ${connected.length === 1 ? "is" : "are"} connected`] : []),
		...(connected.length < added.length ? ["Claude Code is turned on"] : []),
	].join(" and ");
}

/** Settings → Providers: connecting or losing a provider never changes the
 * saved models, so say what they use now and offer to go through them. */
export function ProviderModelReview({ onSave }: { onSave: (models: ModelsSettings) => Promise<boolean> }) {
	const { catalog } = useModelCatalog();
	const { added, acknowledge } = useNewProviders(catalog);
	const [open, setOpen] = useState(false);
	// A reload has no snapshot; the dialog and its unsaved choices outlive it.
	const [last, setLast] = useState(catalog);
	useEffect(() => { if (catalog) setLast(catalog); }, [catalog]);
	const known = catalog ?? last;
	const connected = (id: string) => !!known?.providers.some((p) => p.id === id && p.keyPresent);
	const lost = known && !known.antigravityDiscoveryNeeded ? slotUse(known.slots, (id) => !connected(id)) : [];
	const text = !known || !savedSlotsConfigured(known.slots) ? undefined
		: lost.length ? `${lost.join(", and ")}, which ${lost.length === 1 ? "isn't" : "aren't"} connected.`
		: added.length ? `${addedText(added)}. ${slotUse(known.slots, () => true, true).join(", and ")}.`
		: undefined;
	const canReview = !!known?.models.some((m) => connected(m.provider));
	return (
		<>
			{text && (
				<div role="status" data-testid="provider-model-review" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-background px-3 py-2 font-ui text-xs">
					<p className="min-w-0 flex-1 basis-60 text-foreground">{text}</p>
					<span className="flex items-center gap-2">
						{!lost.length && <Button type="button" variant="ghost" size="xs" data-testid="provider-model-keep" onClick={acknowledge}>Keep current models</Button>}
						{canReview && <Button type="button" variant="outline" size="xs" data-testid="provider-model-review-open" onClick={() => setOpen(true)}>Review models</Button>}
					</span>
				</div>
			)}
			<SetupDialog open={open} persist={onSave} onClose={() => setOpen(false)} onDone={() => { setOpen(false); acknowledge(); }} />
		</>
	);
}
