"use client";

import { useEffect, useRef } from "react";

export const FORMULA_SHEETS_CHANGED_EVENT = "lh:formula-sheets-changed";
export const CHAT_FORMULA_SHEET_CHANGED_EVENT = "lh:chat-formula-sheet-changed";
export const OPEN_FORMULA_SHEET_MANAGER_EVENT = "lh:open-formula-sheet-manager";
export const OPEN_FORMULA_SHEET_PANEL_EVENT = "lh:open-formula-sheet-panel";

export function notifyFormulaSheetsChanged(sheetId?: string): void {
	window.dispatchEvent(new CustomEvent(FORMULA_SHEETS_CHANGED_EVENT, { detail: { sheetId } }));
}

export function useFormulaSheetsChanged(handler: (sheetId?: string) => void): void {
	const ref = useRef(handler);
	ref.current = handler;
	useEffect(() => {
		const listener = (e: Event) => {
			const sheetId = (e as CustomEvent<{ sheetId?: string }>).detail?.sheetId;
			ref.current(sheetId);
		};
		window.addEventListener(FORMULA_SHEETS_CHANGED_EVENT, listener);
		return () => window.removeEventListener(FORMULA_SHEETS_CHANGED_EVENT, listener);
	}, []);
}

export function notifyChatFormulaSheetChanged(chatId: string, formulaSheetId: string | undefined): void {
	window.dispatchEvent(new CustomEvent(CHAT_FORMULA_SHEET_CHANGED_EVENT, { detail: { chatId, formulaSheetId } }));
}

export function useChatFormulaSheetChanged(
	chatId: string | undefined,
	handler: (formulaSheetId: string | undefined) => void,
): void {
	const ref = useRef(handler);
	ref.current = handler;
	useEffect(() => {
		if (!chatId) return;
		const listener = (e: Event) => {
			const detail = (e as CustomEvent<{ chatId?: string; formulaSheetId?: string }>).detail;
			if (detail?.chatId === chatId) ref.current(detail.formulaSheetId);
		};
		window.addEventListener(CHAT_FORMULA_SHEET_CHANGED_EVENT, listener);
		return () => window.removeEventListener(CHAT_FORMULA_SHEET_CHANGED_EVENT, listener);
	}, [chatId]);
}

export function requestOpenFormulaSheetManager(detail?: { sheetId?: string; chatId?: string }): void {
	window.dispatchEvent(new CustomEvent(OPEN_FORMULA_SHEET_MANAGER_EVENT, { detail }));
}

export function requestOpenFormulaSheetPanel(chatId: string, tab?: "latex" | "images" | "memorize"): void {
	window.dispatchEvent(new CustomEvent(OPEN_FORMULA_SHEET_PANEL_EVENT, { detail: { chatId, tab } }));
}
