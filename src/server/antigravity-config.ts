import { getAntigravityBinary } from "../agent/antigravity/binary.ts";
import { antigravitySignedIn } from "../agent/antigravity/profile.ts";
import { settingsStore } from "../store/settings.ts";

/** Fresh admission state, not a process-wide cache. */
export function antigravityEnabled(): boolean {
	return settingsStore.readSettings()?.antigravity?.enabled === true;
}

/** Opt-in, installed, and signed in on the LearnHarness profile (token file exists;
 *  never read). Not a quota or model-access verdict. */
export function antigravityAvailable(): boolean {
	return antigravityEnabled() && getAntigravityBinary() !== null && antigravitySignedIn();
}

/** Helper agents and automatic follow-ups may use Antigravity unless the learner turned it off. */
export function antigravityBackgroundAllowed(): boolean {
	return settingsStore.readSettings()?.antigravity?.allowBackgroundUse !== false;
}
