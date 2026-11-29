import * as fs from "node:fs";
import * as path from "node:path";
import { ONBOARDING_FILE } from "../../config.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";

/** First-run state, kept with the data (not the browser) so the welcome tour
 *  shows once across the browser and the desktop app. */
export type Onboarding = { tourSeenAt: string | null };

export function readOnboarding(file = ONBOARDING_FILE): Onboarding {
	try {
		const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<Onboarding>;
		return { tourSeenAt: typeof parsed.tourSeenAt === "string" ? parsed.tourSeenAt : null };
	} catch {
		return { tourSeenAt: null };
	}
}

export function markTourSeen(file = ONBOARDING_FILE, now = new Date()): Onboarding {
	const next = { tourSeenAt: now.toISOString() };
	fs.mkdirSync(path.dirname(file), { recursive: true });
	writeFileAtomicSync(file, `${JSON.stringify(next, null, "\t")}\n`);
	return next;
}
