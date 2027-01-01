"use client";

import { useCallback, useState } from "react";
import { modelDisconnectedText, modelProviderLabel, modelUnavailableText, type ModelCatalogHttpResponse } from "@/src/core";
import { useModelCatalog } from "@/components/model-catalog";
import { openModelPicker, selectedModelUnavailable } from "@/components/setup-cta";
import { Button } from "@/components/ui/button";

export interface ModelProblem {
	/** `list-failed` means the model may be fine: its provider's list didn't load. */
	kind: "unavailable" | "disconnected" | "list-failed";
	text: string;
}

/** Why the selected model can't run. `rejected` is a refusal the catalog
 * doesn't know about: the provider itself turned this model down. */
export function modelProblem(catalog: ModelCatalogHttpResponse | undefined, selected: string | undefined, rejected = false): ModelProblem | undefined {
	if (!catalog || !selected) return;
	const split = selected.indexOf(":");
	const provider = selected.slice(0, split), id = selected.slice(split + 1);
	if (selectedModelUnavailable(catalog, selected)) {
		const row = catalog.providers.find((p) => p.id === provider);
		if (row?.catalogError) return { kind: "list-failed", text: `Couldn't load your ${modelProviderLabel(provider)} models.` };
		if (!row?.keyPresent) return { kind: "disconnected", text: modelDisconnectedText(provider, id) };
	} else if (!rejected) return;
	return { kind: "unavailable", text: modelUnavailableText(provider, id) };
}

/** The notice's state plus the gate every model-starting action shares. */
export function useModelProblem(selected: string | undefined, rejected = false) {
	const { catalog, refresh } = useModelCatalog();
	const problem = modelProblem(catalog, selected, rejected);
	const listFailed = problem?.kind === "list-failed";
	const unavailable = selectedModelUnavailable(catalog, selected);
	/** True when the action must wait. Never substitutes a model. A provider's
	 * own rejection doesn't block: only trying again can show it was lifted. */
	const blockedByModel = useCallback(() => {
		if (!unavailable) return false;
		if (listFailed) refresh(); else openModelPicker();
		return true;
	}, [unavailable, listFailed, refresh]);
	return { problem, blockedByModel, refresh };
}

/** Above the composer, before the learner sends anything. */
export function ModelNotice({ problem }: { problem: ModelProblem | undefined }) {
	const { catalog, failed, refresh } = useModelCatalog();
	const [retried, setRetried] = useState<ModelCatalogHttpResponse>();
	if (!problem) return null;
	const retrying = !!retried && retried === catalog && !failed;
	return (
		<div data-testid="model-notice" className="pointer-events-auto mb-2 flex w-full items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2 font-ui text-xs"
			// The composer's page-wide Enter must not take a key meant for this button.
			onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") event.stopPropagation(); }}>
			<p role="alert" className="min-w-0 text-foreground [overflow-wrap:anywhere]">{problem.text}</p>
			{problem.kind === "list-failed" ? (
				<Button type="button" variant="outline" size="xs" data-testid="model-notice-retry" disabled={retrying} aria-busy={retrying}
					onClick={() => { setRetried(catalog); refresh(); }}>{retrying ? "Trying…" : "Try again"}</Button>
			) : (
				<Button type="button" variant="outline" size="xs" data-testid="model-notice-choose" onClick={openModelPicker}>Choose a model</Button>
			)}
		</div>
	);
}
