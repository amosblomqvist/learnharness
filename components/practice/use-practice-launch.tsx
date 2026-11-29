"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { SetupDialog } from "@/components/setup-dialog";
import { useModelSetup } from "@/components/setup-cta";
import { defaultPracticeConfig, type PracticeTopic } from "@/src/core";
import { seedPractice } from "./practice-seed";
import { createPractice } from "./practice-api";

/** Starting practice from elsewhere (the graph): Practice opens the form
 *  with the topics filled in; Make a quiz generates a default quiz at once. */
export function usePracticeLaunch(initialConfigured = true) {
	const router = useRouter();
	const { configured, zeroKeys } = useModelSetup(initialConfigured);
	const [setupOpen, setSetupOpen] = useState(false);
	const [failed, setFailed] = useState<string | null>(null);
	const busy = useRef(false);

	const openForm = (topics: PracticeTopic[], from?: string) => {
		seedPractice({ topics, ...(from ? { from } : {}) });
		router.push("/practice/new");
	};

	const quickQuiz = async (topics: PracticeTopic[]) => {
		if (busy.current || topics.length === 0) return;
		if (!configured || zeroKeys) { setSetupOpen(true); return; }
		busy.current = true;
		setFailed(null);
		try {
			const set = await createPractice({ ...defaultPracticeConfig("quiz"), topics });
			router.push(`/practice/${set.id}`);
		} catch (e) {
			busy.current = false;
			setFailed(e instanceof Error ? e.message : "Couldn't make the quiz.");
		}
	};

	const dialog = <SetupDialog open={setupOpen} onClose={() => setSetupOpen(false)} onDone={() => setSetupOpen(false)} />;
	return { openForm, quickQuiz, dialog, failed };
}
