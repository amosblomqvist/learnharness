"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { SetupDialog } from "@/components/setup-dialog";
import { openModelPicker, selectedModelUnavailable, useModelSetup } from "@/components/setup-cta";
import { SessionStarter } from "@/components/start-session";

export type LessonClaim = { id: string; name: string; statement: string };

/** Opens a lesson from practice results (Review these claims, Ask about
 *  this question), behind home's guards: setup first when unconfigured,
 *  the model picker when the model is unavailable. */
export function useLessonStart() {
	const router = useRouter();
	const { catalog, configured, zeroKeys } = useModelSetup(true);
	const [setupOpen, setSetupOpen] = useState(false);
	const [failed, setFailed] = useState(false);
	const busy = useRef(false);
	const starter = useRef(new SessionStarter());

	const start = async (opening: string, claims: readonly LessonClaim[] = []) => {
		if (busy.current) return;
		if (!configured || zeroKeys) { setSetupOpen(true); return; }
		const strong = catalog?.slots.strong?.model;
		if (selectedModelUnavailable(catalog, strong ? `${strong.provider}:${strong.id}` : undefined)) { openModelPicker(); return; }
		busy.current = true;
		setFailed(false);
		try {
			const target = await starter.current.start({ title: opening, ...(claims.length ? { graphContext: { propositions: claims } } : {}) }, fetch, JSON.stringify(catalog?.slots.strong));
			router.push(target);
		} catch {
			busy.current = false;
			setFailed(true);
		}
	};

	const dialog = <SetupDialog open={setupOpen} onClose={() => setSetupOpen(false)} onDone={() => setSetupOpen(false)} />;
	return { start, dialog, failed };
}
