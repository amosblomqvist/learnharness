"use client";

import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useId,
	useRef,
	useState,
	type RefObject,
} from "react";

import { useInteractionLayers, type CloseOutcome } from "@/components/interaction-layers";
import { lazyComponent } from "@/components/idle-preload";
import type { UserSettings } from "@/src/core";
import { ChatGPTUIProvider } from "./chatgpt-connection.tsx";
import { NativeSubscriptionUIProvider } from "./subscription-connections.tsx";

// The sections pull in the Markdown and chat renderers, which most pages never need at startup.
const settingsDialog = lazyComponent(() => import("./settings-dialog-body.tsx").then((m) => m.SettingsDialog));

export const SETTINGS_SECTIONS = [
	{ id: "models", label: "Models" },
	{ id: "keys", label: "Providers and keys" },
	{ id: "dictation", label: "Dictation" },
	{ id: "tools", label: "Tools" },
	{ id: "voice", label: "Voice" },
	{ id: "usage", label: "Usage" },
	{ id: "graph", label: "Knowledge graph" },
	{ id: "prompts", label: "Prompts and tools" },
	{ id: "keyboard", label: "Shortcuts" },
] as const;
export type SectionId = (typeof SETTINGS_SECTIONS)[number]["id"];

/** Retired section ids keep resolving to where their rows live. */
export function resolveSettingsSection(section?: string | null, row?: string | null): SectionId {
	if (section === "keys" && row === "DEEPGRAM_API_KEY") return "dictation";
	if (section === "agent" || section === "appearance" || section === "general") return "models";
	return SETTINGS_SECTIONS.some((s) => s.id === section) ? section as SectionId : "models";
}

/** `row` is the key id (the env-var name, e.g. DEEPGRAM_API_KEY), not the row's testid. */
const DialogContext = createContext<{ open: (section?: string, row?: string) => void }>({ open: () => {} });
// Authority belongs to the persistent Settings host, not a particular field or
// open/close lifetime: a delayed response must not roll back a newer ACK.
export interface SettingsWriteOrder {
	issued: number;
	acknowledged: number;
	disclosureSave?: Promise<void>;
	record?: UserSettings;
	fileAccessError?: string | null;
	pendingWrites: number;
	promptDeletion?: Promise<void>;
	listeners: Set<(record: UserSettings, fileAccessError: string | null) => void>;
}
export const newWriteOrder = (): SettingsWriteOrder => ({ issued: 0, acknowledged: 0, pendingWrites: 0, listeners: new Set() });
export const WriteOrderContext = createContext<RefObject<SettingsWriteOrder> | null>(null);

export function SettingsDialogProvider({
	children,
}: {
	children: React.ReactNode;
}) {
	const interactions = useInteractionLayers();
	const layerId = useId();
	const writeOrder = useRef(newWriteOrder());
	const [show, setShow] = useState(false);
	const [landOn, setLandOn] = useState<SectionId>("models");
	const [landOnRow, setLandOnRow] = useState<string | null>(null);
	const [navigationRequest, setNavigationRequest] = useState(0);
	const open = useCallback((section?: string, row?: string) => {
		// Returning to this singleton is a bounded request, not a forced pop.
		// Controlled layers may accept closure before React commits it.
		if (interactions.getLayer(layerId) && interactions.popTo(layerId) !== "closed") return;
		interactions.invalidateOpening();
		setNavigationRequest(request => request + 1);
		setLandOn(resolveSettingsSection(section, row));
		setLandOnRow(row ?? null);
		setShow(true);
	}, [interactions, layerId]);
	const close = useCallback((): CloseOutcome => { setShow(false); return "closed"; }, []);
	useEffect(() => window.lh?.onOpenSettings?.((section) => open(section)), [open]);
	const SettingsDialog = settingsDialog.useLazy(show);
	return (
		<ChatGPTUIProvider><NativeSubscriptionUIProvider><WriteOrderContext.Provider value={writeOrder}><DialogContext.Provider value={{ open }}>
			{children}
			{show && SettingsDialog && (
				<SettingsDialog onClose={close} initialSection={landOn} initialRow={landOnRow} navigationRequest={navigationRequest} layerId={layerId} />
			)}
		</DialogContext.Provider></WriteOrderContext.Provider></NativeSubscriptionUIProvider></ChatGPTUIProvider>
	);
}

export function useSettingsDialog() {
	return useContext(DialogContext);
}

