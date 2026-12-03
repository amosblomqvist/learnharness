import fs from "node:fs";
import path from "node:path";
import type { GraphPaths } from "../../config.ts";
import { emptySourceOrganization, parseSourceOrganization } from "../core/source-organization.ts";
import type { SourceOrganizationStore } from "../core/ports.ts";
import { emit } from "../core/events.ts";
import { assertGraphFormat, ensureGraphFormat } from "./graph-format.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";

/** One project's folders and source names (source-organization.json in the
 *  project's graph directory, under the same format stamp). */
export function createSourceOrganizationStore(paths: Pick<GraphPaths, "sourceOrganization" | "format">): SourceOrganizationStore {
	const file = paths.sourceOrganization;
	return {
		read() {
			assertGraphFormat(paths.format);
			let raw: string;
			try { raw = fs.readFileSync(file, "utf8"); }
			catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptySourceOrganization();
				throw error;
			}
			return parseSourceOrganization(JSON.parse(raw));
		},
		write(state) {
			assertGraphFormat(paths.format);
			const valid = parseSourceOrganization(state);
			fs.mkdirSync(path.dirname(file), { recursive: true });
			ensureGraphFormat(paths.format);
			writeFileAtomicSync(file, JSON.stringify(valid, null, "\t") + "\n");
			removeLeftoverTemps(file); // crash leftovers could still place deleted sources
			emit("sources-changed", {});
		},
	};
}
