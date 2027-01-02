import { KEYMAP_CHANGED_EVENT, loadOverrides, saveOverrides, SHIFT_ENTER_SUBMIT, shiftEnterSubmits } from "@/src/core";

const key = "lh:shift-enter-submits";
type Preference = { enabled: boolean; migrate: boolean; writable: boolean };
const preferences = new WeakMap<Document, Preference>();

// The desktop server's port changes on restart. Read the profile once per
// document, not on every keystroke. Browsers keep using their existing keymap.
function desktopPreference(): Preference | undefined {
	const bridge = typeof window !== "undefined" && window.lh?.uiPreferences;
	if (!bridge) return;
	const cached = preferences.get(window.document);
	if (cached) return cached;
	let state: Preference;
	try {
		const raw = bridge.read(key);
		// An explicit false wins over an older origin's enabled override.
		const migrate = raw === null && shiftEnterSubmits();
		state = { enabled: raw === "true" || migrate, migrate, writable: true };
	} catch {
		state = { enabled: shiftEnterSubmits(), migrate: false, writable: false };
	}
	preferences.set(window.document, state);
	return state;
}

function persist(state: Preference, enabled: boolean) {
	state.enabled = enabled;
	state.migrate = false;
	if (!state.writable) return;
	try {
		void window.lh?.uiPreferences?.write(key, String(enabled)).catch(() => { /* Keep in memory. */ });
	} catch { /* An unavailable bridge must not break typing. */ }
}

export function getSubmitPreference(): boolean {
	return desktopPreference()?.enabled ?? shiftEnterSubmits();
}

// Run at subscription, never write from React's render/snapshot path.
export function migrateSubmitPreference() {
	const state = desktopPreference();
	if (state?.migrate) persist(state, true);
}

export function setSubmitPreference(enabled: boolean) {
	const state = desktopPreference();
	if (state) {
		persist(state, enabled);
		window.dispatchEvent(new window.Event(KEYMAP_CHANGED_EVENT));
	} else {
		const overrides = loadOverrides();
		if (enabled) overrides["question-submit"] = SHIFT_ENTER_SUBMIT;
		else delete overrides["question-submit"];
		saveOverrides(overrides);
	}
}

export function resetKeyboardPreferences() {
	const state = desktopPreference();
	if (state) persist(state, false);
	saveOverrides({});
}
