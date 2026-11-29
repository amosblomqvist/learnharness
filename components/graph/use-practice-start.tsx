"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { SetupDialog } from "@/components/setup-dialog";
import { openModelPicker, selectedModelUnavailable, useModelSetup } from "@/components/setup-cta";
import { SessionStarter } from "@/components/start-session";
import type { GraphModel } from "./graph-model";

/** Starts a practice session on chosen claims, behind the same guards as
 *  home: unconfigured or keyless opens setup, an unavailable model opens
 *  the picker, and nothing is created until those pass. */
export function usePracticeStart(model: GraphModel | null, initialConfigured: boolean) {
	const router = useRouter();
	const { catalog, configured, zeroKeys } = useModelSetup(initialConfigured);
	const [setupOpen, setSetupOpen] = useState(false);
	const [failed, setFailed] = useState(false);
	const busy = useRef(false);
	const starter = useRef(new SessionStarter());

	const practice = async (ids: string[], label: string) => {
		if (busy.current || !model) return;
		if (!configured || zeroKeys) { setSetupOpen(true); return; }
		const strong = catalog?.slots.strong?.model;
		if (selectedModelUnavailable(catalog, strong ? `${strong.provider}:${strong.id}` : undefined)) { openModelPicker(); return; }
		const propositions = ids.flatMap((id) => {
			const c = model.byId.get(id);
			return c ? [{ id: c.id, name: c.name, statement: c.statement }] : [];
		});
		if (propositions.length === 0) return;
		busy.current = true;
		setFailed(false);
		try {
			const target = await starter.current.start({ title: `Practice: ${label}`, kind: "practice", graphContext: { propositions } }, fetch, JSON.stringify(catalog?.slots.strong));
			router.push(target);
		} catch {
			busy.current = false;
			setFailed(true);
		}
	};

	const dialog = <SetupDialog open={setupOpen} onClose={() => setSetupOpen(false)} onDone={() => setSetupOpen(false)} />;
	return { practice, dialog, failed };
}
