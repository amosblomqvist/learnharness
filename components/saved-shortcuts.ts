// The desktop app starts on a new port, and so with an empty localStorage, on
// every launch. A device file keeps the changed shortcuts there. localStorage
// stays the working copy core/keyboard.ts reads: it is filled from the file
// before any key is handled, and every save goes to the file. Browsers keep
// only localStorage.
import { KEYMAP_CHANGED_EVENT, loadOverrides } from "@/src/core";
import { readShortcuts, SHORTCUTS_KEY, writeShortcuts } from "../electron/shortcuts-codec.cjs";
import { uiPreference } from "./ui-preferences";

const kept = new WeakSet<Window>();

export function keepShortcutsAcrossLaunches(win: Window & typeof globalThis): void {
	if (!win.lh?.uiPreferences || kept.has(win)) return;
	kept.add(win);
	const file = uiPreference(win.document, SHORTCUTS_KEY);
	const save = () => {
		// A failed write leaves the file behind until the next save, which
		// writes every changed shortcut again.
		try { void file.write(writeShortcuts(loadOverrides()))?.catch(() => {}); }
		catch { /* Storage is optional. */ }
	};
	try {
		const raw = file.read(); // The desktop bridge answers synchronously.
		if (raw === null) {
			// No file yet. A stable origin, as in desktop development, may
			// still hold shortcuts to carry over.
			if (Object.keys(loadOverrides()).length) save();
		} else {
			const saved = readShortcuts(raw);
			if (!saved) throw new Error("Unreadable shortcuts.");
			if (Object.keys(saved).length) win.localStorage.setItem(SHORTCUTS_KEY, JSON.stringify(saved));
			else win.localStorage.removeItem(SHORTCUTS_KEY);
		}
		win.addEventListener(KEYMAP_CHANGED_EVENT, save);
	} catch {
		// An unreadable file means default shortcuts. Nothing is saved over it,
		// nor over a good file whose shortcuts couldn't be put in effect.
		try { win.localStorage.removeItem(SHORTCUTS_KEY); }
		catch { /* Storage is optional. */ }
	}
}
