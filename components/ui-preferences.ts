import type { RIGHT_PANEL_LAYOUT_KEY } from "../electron/right-panel-layout-codec.cjs";
import type { SHORTCUTS_KEY } from "../electron/shortcuts-codec.cjs";
import type { STRUCTURE_FILTERS_KEY } from "../electron/structure-filters-codec.cjs";
import { updatePreference } from "../electron/ui-preference-values.cjs";

// Private host plumbing, not a supported plugin API. The desktop bridge is
// ambient in the trusted renderer; main requires a codec allowlist entry.
type UIPreferenceKey = typeof RIGHT_PANEL_LAYOUT_KEY | typeof STRUCTURE_FILTERS_KEY | typeof SHORTCUTS_KEY;
export interface DesktopUIPreferences {
	read(key: UIPreferenceKey): string | null;
	write(key: UIPreferenceKey, raw: string): Promise<void>;
}
export interface UIPreference {
	read(): string | null | Promise<string | null>;
	write(raw: string): void | Promise<void>;
}

export function uiPreference(document: Document, key: UIPreferenceKey): UIPreference {
	const win = document.defaultView;
	const desktop = win?.lh?.uiPreferences;
	if (!desktop) return {
		read: () => win?.localStorage.getItem(key) ?? null,
		// Merged with what is stored now, which another tab may have written.
		write: raw => win?.localStorage.setItem(key, updatePreference(key, win.localStorage.getItem(key), raw)),
	};

	let pending: Promise<void> | undefined;
	let latest: string;
	return {
		read: () => desktop.read(key),
		write(raw) {
			latest = raw;
			// Batch only within this turn (e.g. select then attach). Send before
			// the next input/quit task, even if a prior IPC ack is outstanding.
			return pending ??= Promise.resolve().then(() => {
				pending = undefined;
				return desktop.write(key, latest);
			});
		},
	};
}
