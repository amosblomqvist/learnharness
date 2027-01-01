"use client";

import { createContext, useMemo, useState } from "react";
import type { ChatSettings, ModelCatalogResponse } from "@/src/core";

/** The model picked on a draft (Home, /chat/new) for the session it is about
 * to start. Undefined follows the Strong slot. */
export interface DraftModel {
	pick: ChatSettings | undefined;
	setPick: (pick: ChatSettings | undefined) => void;
}
export const DraftModelContext = createContext<DraftModel | null>(null);

/** Lives as long as the draft screen, so leaving it discards the pick. */
export function useDraftModel(catalog: Pick<ModelCatalogResponse, "slots"> | undefined) {
	const [pick, setPick] = useState<ChatSettings>();
	const model = pick?.model ?? catalog?.slots.strong?.model;
	return {
		draft: useMemo(() => ({ pick, setPick }), [pick]),
		selected: model && `${model.provider}:${model.id}`,
	};
}
