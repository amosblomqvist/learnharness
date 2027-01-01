"use client";

import { useCallback, useEffect, useState } from "react";
import { MODEL_SLOTS, type ModelCatalogHttpResponse } from "@/src/core";

/** Providers connected since this screen opened that offer models none of
 * the saved slots use yet. The first complete catalog is the baseline. */
export function useNewProviders(catalog: ModelCatalogHttpResponse | undefined) {
	const [baseline, setBaseline] = useState<readonly string[]>();
	const complete = catalog && !catalog.antigravityDiscoveryNeeded ? catalog : undefined;
	const connected = (from: ModelCatalogHttpResponse) => from.providers.filter((p) => p.keyPresent).map((p) => p.id);
	useEffect(() => {
		if (!complete) return;
		const now = connected(complete);
		// Losing a provider makes its next connection new again.
		setBaseline((before) => !before ? now : before.every((id) => now.includes(id)) ? before : before.filter((id) => now.includes(id)));
	}, [complete]);
	const added = complete && baseline
		? connected(complete).filter((id) => !baseline.includes(id)
			&& complete.models.some((m) => m.provider === id)
			&& !MODEL_SLOTS.some((slot) => complete.slots[slot]?.model.provider === id))
		: [];
	const acknowledge = useCallback(() => { if (complete) setBaseline(connected(complete)); }, [complete]);
	return { added, acknowledge };
}
