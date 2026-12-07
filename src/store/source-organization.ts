import fs from "node:fs";
import path from "node:path";
import { SOURCE_ORGANIZATION_FILE } from "../../config.ts";
import { emptySourceOrganization, parseSourceOrganization, type SourceOrganization } from "../core/source-organization.ts";
import type { SourceOrganizationStore } from "../core/ports.ts";
import { emit } from "../core/events.ts";
import { assertGraphFormat, ensureGraphFormat } from "./graph-format.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import {
	clearStorageIncident,
	CorruptStoreError,
	recordStorageIncident,
	recoverJsonFromBackupSync,
	writeRollingBackupSync,
} from "./storage-safety.ts";

function validateOrgBackup(parsed: unknown): { valid: true; value: SourceOrganization } | { valid: false } {
	try {
		return { valid: true, value: parseSourceOrganization(parsed) };
	} catch {
		return { valid: false };
	}
}

export const sourceOrganizationStore: SourceOrganizationStore = {
	read() {
		assertGraphFormat();
		const fileName = path.basename(SOURCE_ORGANIZATION_FILE);
		let raw: string;
		try {
			raw = fs.readFileSync(SOURCE_ORGANIZATION_FILE, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptySourceOrganization();
			recordStorageIncident({
				store: "source-organization",
				fileName,
				kind: "unreadable",
				message: `Could not read ${fileName}.`,
			});
			throw error;
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch {
			const recovery = recoverJsonFromBackupSync(
				SOURCE_ORGANIZATION_FILE,
				raw,
				validateOrgBackup,
				{ store: "source-organization", trailingNewline: true },
			);
			if (recovery.recovered) return recovery.value;
			throw new CorruptStoreError(
				"source-organization",
				fileName,
				`${fileName} is corrupt and has no valid backup.`,
				recovery.quarantineFile,
			);
		}

		// Preserve honest refusal on newer-schema version without quarantining or falling back to .bak.
		if (
			parsed &&
			typeof parsed === "object" &&
			!Array.isArray(parsed) &&
			typeof (parsed as { version?: unknown }).version === "number" &&
			(parsed as { version: number }).version > 1
		) {
			return parseSourceOrganization(parsed);
		}

		try {
			const result = parseSourceOrganization(parsed);
			clearStorageIncident("source-organization", fileName, ["quarantined", "unreadable"]);
			return result;
		} catch {
			const recovery = recoverJsonFromBackupSync(
				SOURCE_ORGANIZATION_FILE,
				raw,
				validateOrgBackup,
				{ store: "source-organization", trailingNewline: true },
			);
			if (recovery.recovered) return recovery.value;
			throw new CorruptStoreError(
				"source-organization",
				fileName,
				`${fileName} is invalid and has no valid backup.`,
				recovery.quarantineFile,
			);
		}
	},
	write(state) {
		assertGraphFormat();
		const valid = parseSourceOrganization(state);
		fs.mkdirSync(path.dirname(SOURCE_ORGANIZATION_FILE), { recursive: true });
		ensureGraphFormat();
		writeRollingBackupSync(SOURCE_ORGANIZATION_FILE, {
			validate: (parsed) => validateOrgBackup(parsed).valid,
		});
		writeFileAtomicSync(SOURCE_ORGANIZATION_FILE, JSON.stringify(valid, null, "\t") + "\n");
		removeLeftoverTemps(SOURCE_ORGANIZATION_FILE); // crash leftovers could still place deleted sources
		clearStorageIncident("source-organization", path.basename(SOURCE_ORGANIZATION_FILE), ["quarantined", "unreadable"]);
		emit("sources-changed", {});
	},
};
