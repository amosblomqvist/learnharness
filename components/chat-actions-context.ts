"use client";

import { createContext } from "react";

// Its own module so artifact cards can read it without importing the whole chat view.

/** The central jobs poll calls syncFromServer when a background job settles; its
 * wake turn is already persisted by then, so one pull replaces local state. */
export const ChatActionsContext = createContext<{
	chatId: string;
	syncFromServer: () => Promise<void>;
	sendText: (text: string) => void;
	openSetup: () => void;
} | null>(null);
