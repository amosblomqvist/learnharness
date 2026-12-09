import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";

import { COMMUNITY_STAGE_PREFIX } from "../core/plugins.ts";

/** Use the entire installed dist tree, not only the host's executable snapshot.
 * A locally edited file or an added directory makes an update ineligible. */
export function catalogTreeDigest(root: string): string | undefined {
	const hash = createHash("sha256");
	let count = 0, bytes = 0;
	function visit(relative: string, depth: number) {
		const filename = path.join(root, relative);
		const stat = fs.lstatSync(filename);
		if (++count > 1550 || depth > 16 || stat.isSymbolicLink()) throw new Error("Different folder layout");
		hash.update(`${relative.length}:${relative}:`);
		if (stat.isDirectory()) {
			hash.update("d:");
			for (const name of fs.readdirSync(filename).sort()) visit(relative ? `${relative}/${name}` : name, depth + 1);
		} else if (stat.isFile()) {
			if ((bytes += stat.size) > 48 * 1024 * 1024) throw new Error("Different folder layout");
			const contents = fs.readFileSync(filename);
			hash.update(`f:${contents.length}:`).update(contents);
		} else throw new Error("Different folder layout");
	}
	try { visit("", 0); return hash.digest("hex"); } catch { return undefined; }
}

/** Staged publication is synchronous under the host's lifecycle queue. Only
 * dist is replaced. If rollback itself fails, keep the old build for recovery. */
export function publishCatalogFiles(directory: string, id: string, files: ReadonlyMap<string, Buffer>, mode: "new" | "update" | "reinstall", save: (digest: string) => void) {
	const root = path.join(directory, id), dist = path.join(root, "dist");
	const stage = fs.mkdtempSync(path.join(directory, COMMUNITY_STAGE_PREFIX));
	const incoming = path.join(stage, id), built = path.join(incoming, "dist"), backup = path.join(stage, "old-dist");
	let backedUp = false, published = false;
	try {
		fs.mkdirSync(built, { recursive: true });
		for (const [relative, contents] of files) {
			const filename = path.join(built, relative);
			if (!filename.startsWith(built + path.sep)) throw new Error("Unsafe package file");
			fs.mkdirSync(path.dirname(filename), { recursive: true });
			fs.writeFileSync(filename, contents, { flag: "wx", mode: 0o600 });
		}
		const digest = catalogTreeDigest(built);
		if (!digest) throw new Error("Could not verify staged build");
		if (mode === "update") {
			fs.renameSync(dist, backup); backedUp = true;
		} else if (mode === "reinstall") {
			const stat = fs.lstatSync(root);
			if (!stat.isDirectory() || stat.isSymbolicLink() || fs.lstatSync(dist, { throwIfNoEntry: false })) throw new Error("Retained plugin directory changed");
		}
		// Reinstall into the retained root, never replace its data or siblings.
		if (mode === "new") fs.renameSync(incoming, root);
		else fs.renameSync(built, dist);
		published = true;
		save(digest);
	} catch (error) {
		try {
			if (published) fs.renameSync(mode === "new" ? root : dist, path.join(stage, "uncommitted"));
			if (backedUp) fs.renameSync(backup, dist);
		} catch { throw new Error(`Rollback failed. The previous build, if any, was retained in ${stage}.`); }
		try { fs.rmSync(stage, { recursive: true, force: true }); } catch { /* Staging is not discoverable as a plugin. */ }
		throw error;
	}
	try { fs.rmSync(stage, { recursive: true, force: true }); } catch { /* Committed. Recover/remove leftover staging manually. */ }
}

/** Remove only the attested build. Move it out of discovery first; recheck
 * the staged tree before deletion and restore it if the evidence changed. */
export function removeCatalogFiles(directory: string, id: string, expectedTree: string) {
	const root = path.join(directory, id), dist = path.join(root, "dist");
	const stat = fs.lstatSync(root);
	if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Unsafe plugin directory");
	const stage = fs.mkdtempSync(path.join(directory, COMMUNITY_STAGE_PREFIX));
	const backup = path.join(stage, "old-dist");
	let moved = false;
	try {
		fs.renameSync(dist, backup); moved = true;
		if (catalogTreeDigest(backup) !== expectedTree) throw new Error("The installed build changed");
	} catch (error) {
		if (moved) {
			try { fs.renameSync(backup, dist); }
			catch { throw new Error(`Rollback failed. The previous build was retained in ${stage}.`); }
		}
		try { fs.rmSync(stage, { recursive: true, force: true }); } catch { /* Staging is not discoverable. */ }
		throw error;
	}
	try { fs.rmSync(stage, { recursive: true, force: true }); } catch { /* Removed from discovery; recover/remove leftover staging manually. */ }
}

export const STORE_SOURCE_FILE = ".store-source.json";
export interface StoreSourceFile { sourceUrl: string; installedAt: string }
/** Marks a build installed from a configured plugin repository. */
export function readStoreSourceMetadata(pluginsDir: string, pluginId: string): StoreSourceFile | null {
	const file = path.join(/* turbopackIgnore: true */ pluginsDir, pluginId, STORE_SOURCE_FILE);
	try {
		const parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf8")) as Partial<StoreSourceFile>;
		if (typeof parsed.sourceUrl === "string" && typeof parsed.installedAt === "string") {
			return { sourceUrl: parsed.sourceUrl, installedAt: parsed.installedAt };
		}
		return null;
	} catch {
		return null;
	}
}
