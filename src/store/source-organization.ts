import fs from "node:fs";
import path from "node:path";
import { SOURCE_ORGANIZATION_FILE } from "../../config.ts";
import { emptySourceOrganization, parseSourceOrganization } from "../core/source-organization.ts";
import type { SourceOrganizationStore } from "../core/ports.ts";
import { emit } from "../core/events.ts";
import { assertGraphFormat, ensureGraphFormat } from "./graph-format.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import { getGlobalMap, stampMatches, statFileSync, type FileStamp } from "./stat-cache.ts";

interface CachedSourceOrg {
	stamp: FileStamp;
	state: ReturnType<typeof emptySourceOrganization>;
}
const orgCache = getGlobalMap<CachedSourceOrg>(Symbol.for("lh.cache.sourceOrg"));

const EMPTY_ORG = Object.freeze(emptySourceOrganization());

/** Internal readonly stat-validated read (for graph snapshot caching). */
export function readSourceOrganizationRef(): ReturnType<typeof emptySourceOrganization> {
	assertGraphFormat();
	const live = statFileSync(SOURCE_ORGANIZATION_FILE);
	if (!live) {
		orgCache.delete(SOURCE_ORGANIZATION_FILE);
		try {
			const raw = fs.readFileSync(SOURCE_ORGANIZATION_FILE, "utf8");
			return parseSourceOrganization(JSON.parse(raw));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return EMPTY_ORG;
			throw error;
		}
	}
	const cached = orgCache.get(SOURCE_ORGANIZATION_FILE);
	if (cached && stampMatches(cached.stamp, live)) return cached.state;
	const raw = fs.readFileSync(SOURCE_ORGANIZATION_FILE, "utf8");
	const parsed = parseSourceOrganization(JSON.parse(raw));
	orgCache.set(SOURCE_ORGANIZATION_FILE, { stamp: live, state: parsed });
	return parsed;
}

export const sourceOrganizationStore: SourceOrganizationStore = {
	read() {
		return structuredClone(readSourceOrganizationRef());
	},
	write(state) {
		assertGraphFormat();
		const valid = parseSourceOrganization(state);
		fs.mkdirSync(path.dirname(SOURCE_ORGANIZATION_FILE), { recursive: true });
		ensureGraphFormat();
		writeFileAtomicSync(SOURCE_ORGANIZATION_FILE, JSON.stringify(valid, null, "\t") + "\n");
		orgCache.delete(SOURCE_ORGANIZATION_FILE);
		removeLeftoverTemps(SOURCE_ORGANIZATION_FILE); // crash leftovers could still place deleted sources
		emit("sources-changed", {});
	},
};
