import { createHash } from "node:crypto";
import { parsePluginManifest, parsePluginManifestStructure } from "../core/plugins.ts";
import { readCommunityPluginArchive } from "./community-plugin-zip.ts";

export class CommunityPackageChecksumError extends Error {
	constructor() { super("The release ZIP does not match the catalog checksum"); }
}

/** Verify bytes and structure without extracting to disk or executing plugin code.
 * Omitting expectedId discovers a unique manifest layout; supplying appVersion
 * additionally enforces the host's compatibility constraint. */
export function verifyCommunityPluginPackage(zip: Buffer, options: {
	expectedId?: string;
	expectedVersion?: string;
	expectedApiVersion?: number;
	expectedMinAppVersion?: string;
	expectedSha256?: string;
	appVersion?: string;
}) {
	const sha256 = createHash("sha256").update(zip).digest("hex");
	if (options.expectedSha256 !== undefined && sha256 !== options.expectedSha256) throw new CommunityPackageChecksumError();
	const { files, wrappedId } = readCommunityPluginArchive(zip, options.expectedId);
	const raw = files.get("manifest.json");
	if (!raw || raw.length > 32 * 1024) throw new Error("Missing or oversized manifest");
	const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
	const declaredId: unknown = value && typeof value === "object" ? Reflect.get(value, "id") : undefined;
	const id = options.expectedId ?? wrappedId ?? (typeof declaredId === "string" ? declaredId : "");
	const manifest = options.appVersion === undefined ? parsePluginManifestStructure(value, id) : parsePluginManifest(value, id, options.appVersion);
	if ((options.expectedVersion !== undefined && manifest.version !== options.expectedVersion)
		|| (options.expectedApiVersion !== undefined && manifest.apiVersion !== options.expectedApiVersion)
		|| (options.expectedMinAppVersion !== undefined && manifest.minAppVersion !== options.expectedMinAppVersion)) throw new Error("Manifest does not match the catalog release");
	for (const entry of [manifest.main, manifest.backend, manifest.styles]) if (entry && !files.get(entry)?.length) throw new Error(`Missing or empty build file: ${entry}`);
	return { manifest, sha256, files };
}
