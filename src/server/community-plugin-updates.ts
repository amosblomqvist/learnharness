import * as fs from "node:fs";
import * as path from "node:path";
import { COMMUNITY_ZIP_LIMIT, REPOSITORY_PATTERN, SHA256_PATTERN, type CommunityRelease } from "../core/community-catalog.ts";
import { PLUGIN_ID_PATTERN } from "../core/plugins.ts";
import { verifyCommunityPluginPackage } from "./community-plugin-package.ts";
import { serverLocale, serverTranslate } from "./i18n";

export interface StagedCommunityUpdate {
	id: string;
	repository: string;
	version: string;
	sha256: string;
	installedRevision: string;
	installedTree: string;
}

const MAX_HEADER = 1024;
const versionPattern = /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/;
export const catalogUpdateId = (id: string) => id.length <= 80 && PLUGIN_ID_PATTERN.test(id);
const stat = (file: string) => fs.lstatSync(file, { throwIfNoEntry: false });
const fingerprint = (info: fs.Stats) => `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;

function parseBinding(value: Record<string, unknown>, id: string): StagedCommunityUpdate {
	if (!value || typeof value.repository !== "string" || !REPOSITORY_PATTERN.test(value.repository) ||
		typeof value.version !== "string" || !versionPattern.test(value.version) ||
		![value.sha256, value.installedRevision, value.installedTree].every(value => typeof value === "string" && SHA256_PATTERN.test(value))) throw new Error(serverTranslate(serverLocale(), "pluginUpdateStoreErrors.invalidPendingMetadata"));
	return { id, repository: value.repository, version: value.version, sha256: value.sha256 as string, installedRevision: value.installedRevision as string, installedTree: value.installedTree as string };
}

function parseHeader(bytes: Buffer, id: string): StagedCommunityUpdate {
	const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
	if (!value || value.format !== 1 || value.id !== id) throw new Error(serverTranslate(serverLocale(), "pluginUpdateStoreErrors.invalidPendingMetadata"));
	return parseBinding(value, id);
}

function readExact(fd: number, length: number, position: number): Buffer {
	const bytes = Buffer.alloc(length);
	for (let offset = 0; offset < length;) {
		const size = fs.readSync(fd, bytes, offset, length - offset, position + offset);
		if (!size) throw new Error(serverTranslate(serverLocale(), "pluginUpdateStoreErrors.incompletePendingUpdate"));
		offset += size;
	}
	return bytes;
}

/** A single atomic envelope per id: big-endian metadata length, bounded JSON,
 * then the original ZIP. Temporary files never confer update intent. */
export function createCommunityUpdateStore(pluginDirectory: string) {
	const root = path.resolve(/* turbopackIgnore: true */ pluginDirectory, "..", "plugin-updates");
	function checkRoot(create = false): boolean {
		if (create && !stat(root)) fs.mkdirSync(root, { mode: 0o700 });
		const info = stat(root);
		if (!info) return false;
		if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(serverTranslate(serverLocale(), "pluginUpdateStoreErrors.unsafePendingFolder"));
		return true;
	}
	function filename(id: string, suffix: "pending" | "failed" = "pending") {
		if (!catalogUpdateId(id)) throw new Error(serverTranslate(serverLocale(), "pluginUpdateStoreErrors.invalidPendingId"));
		return path.join(/* turbopackIgnore: true */ root, `${id}.${suffix}`);
	}
	function publish(file: string, chunks: Buffer[], beforePublish?: () => void) {
		const temp = `${file}.tmp`;
		checkRoot(true);
		// Ignored scratch keeps interrupted writes bounded.
		if (stat(temp)) fs.unlinkSync(temp);
		const fd = fs.openSync(temp, "wx", 0o600);
		try {
			try { for (const chunk of chunks) fs.writeFileSync(fd, chunk); fs.fsyncSync(fd); }
			finally { fs.closeSync(fd); }
			beforePublish?.();
			checkRoot();
			const old = stat(file);
			if (old && (!old.isFile() || old.isSymbolicLink() || old.nlink !== 1)) throw new Error(serverTranslate(serverLocale(), "pluginUpdateStoreErrors.unsafeStorageFile"));
			fs.renameSync(temp, file);
		} finally { if (checkRoot() && stat(temp)) fs.unlinkSync(temp); }
	}
	return {
		entries(): Map<string, string> {
			const entries = new Map<string, string>();
			if (checkRoot()) for (const name of fs.readdirSync(/* turbopackIgnore: true */ root)) {
				if (!name.endsWith(".pending")) continue;
				const id = name.slice(0, -".pending".length);
				if (!catalogUpdateId(id)) continue;
				const info = stat(filename(id));
				if (info) entries.set(id, fingerprint(info));
			}
			return entries;
		},
		identity(id: string): string | undefined {
			const file = filename(id), info = checkRoot() ? stat(file) : undefined;
			return info && fingerprint(info);
		},
		read(id: string, withZip = false): { metadata: StagedCommunityUpdate; zip?: Buffer } | undefined {
			const file = filename(id), before = checkRoot() ? stat(file) : undefined;
			if (!before) return;
			if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1) throw new Error(serverTranslate(serverLocale(), "pluginUpdateStoreErrors.unsafePendingFile"));
			const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
			try {
				const opened = fs.fstatSync(fd);
				if (!opened.isFile() || opened.nlink !== 1 || fingerprint(opened) !== fingerprint(before) || opened.size > 4 + MAX_HEADER + COMMUNITY_ZIP_LIMIT) throw new Error(serverTranslate(serverLocale(), "pluginUpdateStoreErrors.invalidPendingFile"));
				const length = readExact(fd, 4, 0).readUInt32BE();
				const zipSize = opened.size - 4 - length;
				if (!length || length > MAX_HEADER || zipSize <= 0 || zipSize > COMMUNITY_ZIP_LIMIT) throw new Error(serverTranslate(serverLocale(), "pluginUpdateStoreErrors.invalidPendingSize"));
				const metadata = parseHeader(readExact(fd, length, 4), id);
				const zip = withZip ? readExact(fd, zipSize, 4 + length) : undefined;
				if (fingerprint(fs.fstatSync(fd)) !== fingerprint(opened)) throw new Error(serverTranslate(serverLocale(), "pluginUpdateStoreErrors.pendingChangedDuringVerification"));
				return { metadata, zip };
			} finally { fs.closeSync(fd); }
		},
		write(metadata: StagedCommunityUpdate, zip: Buffer, beforePublish: () => void) {
			const header = Buffer.from(JSON.stringify({ format: 1, ...metadata }));
			if (!header.length || header.length > MAX_HEADER || !zip.length || zip.length > COMMUNITY_ZIP_LIMIT) throw new Error(serverTranslate(serverLocale(), "pluginUpdateStoreErrors.invalidPendingSize"));
			const length = Buffer.alloc(4);
			length.writeUInt32BE(header.length);
			publish(filename(metadata.id), [length, header, zip], beforePublish);
		},
		readFailure(id: string): StagedCommunityUpdate | undefined {
			const file = filename(id, "failed"), before = checkRoot() ? stat(file) : undefined;
			if (!before) return;
			if (!before.isFile() || before.nlink !== 1 || before.size > MAX_HEADER) throw new Error(serverTranslate(serverLocale(), "pluginUpdateStoreErrors.unsafeFailureReceipt"));
			const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
			try {
				if (fingerprint(fs.fstatSync(fd)) !== fingerprint(before)) throw new Error(serverTranslate(serverLocale(), "pluginUpdateStoreErrors.failureReceiptChanged"));
				const json = readExact(fd, before.size, 0);
				if (fingerprint(fs.fstatSync(fd)) !== fingerprint(before)) throw new Error(serverTranslate(serverLocale(), "pluginUpdateStoreErrors.failureReceiptChanged"));
				return parseBinding(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(json)), id);
			} finally { fs.closeSync(fd); }
		},
		writeFailure({ id, repository, version, sha256, installedRevision, installedTree }: StagedCommunityUpdate) {
			const bytes = Buffer.from(JSON.stringify({ repository, version, sha256, installedRevision, installedTree }));
			if (bytes.length > MAX_HEADER) throw new Error(serverTranslate(serverLocale(), "pluginUpdateStoreErrors.invalidReceiptSize"));
			publish(filename(id, "failed"), [bytes]);
		},
		discardFailure(id: string) {
			const file = filename(id, "failed");
			if (checkRoot() && stat(file)) fs.unlinkSync(file);
		},
		discard(id: string, expected?: string) {
			const file = filename(id);
			const info = checkRoot() ? stat(file) : undefined;
			if (expected !== undefined && (!info || fingerprint(info) !== expected)) return false;
			// Unlink never follows symlinks. Do not remove arbitrary directories.
			if (info) fs.unlinkSync(file);
			return true;
		},
	};
}

/** The feed pin is independent of the envelope; both staging and startup use
 * the installer’s manifest/ZIP verifier. */
export function verifyCommunityUpdate(zip: Buffer, id: string, release: CommunityRelease, appVersion: string) {
	return verifyCommunityPluginPackage(zip, { expectedId: id, expectedVersion: release.version, expectedApiVersion: release.apiVersion,
		expectedMinAppVersion: release.minAppVersion, expectedSha256: release.sha256, appVersion }).files;
}
