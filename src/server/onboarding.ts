import * as fs from "node:fs";
import * as path from "node:path";
import { ONBOARDING_FILE } from "../../config.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";

// Kept with the data, not the browser, so the tour shows once across browser and desktop app.
export type Onboarding = { tourSeenAt: string | null };

export function readOnboarding(): Onboarding {
	try {
		const parsed = JSON.parse(fs.readFileSync(ONBOARDING_FILE, "utf8")) as Partial<Onboarding>;
		return { tourSeenAt: typeof parsed.tourSeenAt === "string" ? parsed.tourSeenAt : null };
	} catch {
		return { tourSeenAt: null };
	}
}

export function markTourSeen(): Onboarding {
	const next = { tourSeenAt: new Date().toISOString() };
	fs.mkdirSync(path.dirname(ONBOARDING_FILE), { recursive: true });
	writeFileAtomicSync(ONBOARDING_FILE, `${JSON.stringify(next, null, "\t")}\n`);
	return next;
}
