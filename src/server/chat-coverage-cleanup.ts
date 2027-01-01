/** Deletion-only bookkeeping. Saved metadata may locate an exact host ledger,
 * never authorize model work or a plugin purge hook. */
import fs from "node:fs";
import path from "node:path";
import { getActiveAuthFile } from "../../config.ts";
import corePluginIds from "../../core-plugins.json";
import type { SavedChatRecord } from "../core/contracts.ts";
import { NATIVE_GRAPH_RECORD_KIND } from "../core/record-kinds.ts";
import { PLUGIN_KIND_LOCAL_ID_PATTERN, hasNoBoundRecord, isNativeSessionKind, isPluginSessionShape, parsePluginKindId, savedSessionKindBinding } from "../core/session-kinds.ts";
import { safePluginDataDirectory } from "../store/plugin-data-paths.ts";
import { createPluginRecordCoverage } from "../store/plugin-record-coverage.ts";
import { pluginDataRoots } from "./plugins.ts";

export interface CoverageCleanup {
	removedRows: number;
	skipped: string[];
}

const dataRootFor = (pluginId: string) => safePluginDataDirectory(pluginDataRoots.community, pluginId, {
	directory: pluginDataRoots.core, ids: corePluginIds,
});

function entries(dir: string): string[] {
	const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
	if (!stat) return [];
	if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Unsafe record coverage directory");
	return fs.readdirSync(dir).filter(id => PLUGIN_KIND_LOCAL_ID_PATTERN.test(id)).sort();
}

/** Best-effort for ordinary deletion, including when a plugin is disabled.
 * Unknown or unsafe bookkeeping is reported, not guessed at or rewritten. */
export function cleanupChatCoverage(chat: SavedChatRecord, requireActive: () => void): CoverageCleanup {
	let removedRows = 0;
	const skipped: string[] = [];
	const skip = (recordId: string, error: unknown) => {
		skipped.push(recordId);
		console.warn(`[chat ${chat.id}] skipped plugin record coverage cleanup (${recordId}):`, error);
	};
	const attempt = (pluginId: string, localId: string) => {
		try {
			const ledger = createPluginRecordCoverage({ resolveRoot: () => dataRootFor(pluginId), localRecordId: localId, authFile: getActiveAuthFile });
			removedRows += ledger.invalidateChat(chat.id, requireActive);
		} catch (error) { skip(`${pluginId}:${localId}`, error); }
	};

	if (Object.hasOwn(chat, "sessionKindBinding")) {
		if (hasNoBoundRecord(chat)) return { removedRows, skipped };
		// Legacy teaching and practice references can guide bookkeeping without
		// authorizing extraction or purge. Free only exists in a valid v3 binding.
		const binding = chat.sessionKindBinding?.shape === "free" ? savedSessionKindBinding(chat) : chat.sessionKindBinding;
		const ref = binding && isPluginSessionShape(binding.shape) ? binding.recordKindId : undefined;
		const owner = parsePluginKindId(ref);
		if (owner) attempt(owner.pluginId, owner.localId);
		else if (ref !== NATIVE_GRAPH_RECORD_KIND) skip("saved-binding", new Error("The saved record reference could not be resolved"));
	} else if (!isNativeSessionKind(chat.kind)) {
		// Only pre-binding experimental plugin chats can need this fallback.
		// A modern or malformed wire record is not an invitation to scan.
		if (!parsePluginKindId(chat.kind) || ![undefined, 1, 2].includes(chat.version)) {
			skip("saved-binding", new Error("The saved record reference could not be resolved"));
		} else {
			const scan = (pluginId: string) => {
				try {
					const dir = dataRootFor(pluginId);
					if (dir) for (const localId of entries(path.join(/* turbopackIgnore: true */ dir, "records"))) attempt(pluginId, localId);
				} catch (error) { skip(pluginId, error); }
			};
			try {
				for (const id of entries(pluginDataRoots.community)) if (!corePluginIds.includes(id)) scan(id);
			} catch (error) { skip("community", error); }
			for (const id of corePluginIds) scan(id);
		}
	}
	return { removedRows, skipped };
}
