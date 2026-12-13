import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";

import { COMMUNITY_STAGE_PREFIX, PLUGIN_ID_PATTERN } from "../core/plugins.ts";

/** Use the entire installed dist tree, not only the host's executable snapshot.
 * A locally edited file or an added directory makes an update ineligible. */
export function catalogTreeDigest(root: string, expectedFiles?: ReadonlyMap<string, Buffer>): string | undefined {
	const hash = createHash("sha256");
	const expectedFolders = new Set([""]);
	for (const filename of expectedFiles?.keys() ?? []) {
		for (let slash = filename.indexOf("/"); slash !== -1; slash = filename.indexOf("/", slash + 1)) expectedFolders.add(filename.slice(0, slash));
	}
	let count = 0, bytes = 0, files = 0;
	function visit(relative: string, depth: number) {
		const filename = path.join(root, relative);
		const stat = fs.lstatSync(filename);
		if (++count > 1550 || depth > 16 || stat.isSymbolicLink()) throw new Error("Different folder layout");
		hash.update(`${relative.length}:${relative}:`);
		if (stat.isDirectory()) {
			if (expectedFiles && !expectedFolders.has(relative)) throw new Error("Different folder layout");
			hash.update("d:");
			for (const name of fs.readdirSync(filename).sort()) visit(relative ? `${relative}/${name}` : name, depth + 1);
		} else if (stat.isFile()) {
			if ((bytes += stat.size) > 48 * 1024 * 1024) throw new Error("Different folder layout");
			const contents = fs.readFileSync(filename);
			const expected = expectedFiles?.get(relative);
			if (expectedFiles && (!expected || !contents.equals(expected))) throw new Error("Different file contents");
			files++;
			hash.update(`f:${contents.length}:`).update(contents);
		} else throw new Error("Different folder layout");
	}
	try { visit("", 0); return !expectedFiles || files === expectedFiles.size ? hash.digest("hex") : undefined; } catch { return undefined; }
}

const stat = (filename: string) => fs.lstatSync(filename, { throwIfNoEntry: false });
const cleanStage = (stage: string) => { try { fs.rmSync(stage, { recursive: true, force: true }); } catch { /* Ignored at discovery; retain for inspection. */ } };

/** Copy through an ordinary ignored stage, then expose a complete old build in
 * one rename. Keep the original backup as evidence until intent is settled. */
function restoreCatalogBackup(directory: string, backup: string, live: string, tree: string) {
	const scratch = fs.mkdtempSync(path.join(directory, COMMUNITY_STAGE_PREFIX)), copy = path.join(scratch, "restore");
	try {
		fs.cpSync(backup, copy, { recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true });
		if (catalogTreeDigest(copy) !== tree || stat(live) || !stat(path.dirname(live))?.isDirectory()) throw new Error("Plugin build changed during recovery");
		fs.renameSync(copy, live);
	} finally { cleanStage(scratch); }
}

export class CatalogRollbackError extends Error {}

/** Staged publication is synchronous under the host's lifecycle queue. Only
 * dist is replaced. If rollback itself fails, keep the old build for recovery. */
export function publishCatalogFiles(directory: string, id: string, files: ReadonlyMap<string, Buffer>, mode: "new" | "update" | "reinstall", save: (digest: string) => void, expectedTree?: string, settle?: () => boolean) {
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
			if (expectedTree !== undefined && !fs.lstatSync(root).isDirectory()) throw new Error("Unsafe plugin directory");
			fs.renameSync(dist, backup); backedUp = true;
			if (expectedTree !== undefined && catalogTreeDigest(backup) !== expectedTree) throw new Error("The installed build changed");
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
			if (published) fs.renameSync(mode === "new" ? root : dist, mode === "update" ? built : path.join(stage, "uncommitted"));
			if (backedUp) {
				if (settle && expectedTree && catalogTreeDigest(backup) === expectedTree) restoreCatalogBackup(directory, backup, dist, expectedTree);
				else fs.renameSync(backup, dist);
			}
		} catch { throw new CatalogRollbackError(`Rollback failed. The previous build, if any, was retained in ${stage}.`); }
		if (!settle || settle()) cleanStage(stage);
		throw error;
	}
	// Never roll back a build after the attestation has committed, including
	// when pending-artifact cleanup fails. Keep backup evidence in that case.
	if (!settle || settle()) cleanStage(stage);
}

export interface CatalogRecovery {
	stage: string;
	backup: string;
	backupTree: string;
	incoming: string;
	live: string;
	outcome: "rolled-back" | "committed";
}

/** Recognize only the existing Update transaction shape. Uninstall has no
 * <id> slot, and Install/Reinstall have no old-dist. A matching state digest
 * is authority to restore the previous build, never to adopt a different one. */
export function recoverCatalogPublications(directory: string, catalog: Readonly<Record<string, { tree: string }>>, coreIds: ReadonlySet<string>) {
	const choices = new Map<string, (Omit<CatalogRecovery, "outcome"> & { hasIncoming: boolean })[]>();
	const publications = new Map<string, CatalogRecovery>();
	const errors: Record<string, string> = Object.create(null);
	for (const name of fs.readdirSync(/* turbopackIgnore: true */ directory)) {
		if (!name.startsWith(COMMUNITY_STAGE_PREFIX) || !/^[A-Za-z0-9]{6}$/.test(name.slice(COMMUNITY_STAGE_PREFIX.length))) continue;
		try {
			const stage = path.join(/* turbopackIgnore: true */ directory, name);
			if (!stat(stage)?.isDirectory()) continue;
			const children = fs.readdirSync(/* turbopackIgnore: true */ stage);
			const id = children.find(child => child !== "old-dist");
			if (children.length !== 2 || !children.includes("old-dist") || !id || id.length > 80 || !PLUGIN_ID_PATTERN.test(id) || coreIds.has(id) || !Object.hasOwn(catalog, id)) continue;
			const slot = path.join(stage, id), backup = path.join(stage, "old-dist"), root = path.join(directory, id);
			if (!stat(slot)?.isDirectory() || !stat(backup)?.isDirectory() || !stat(root)?.isDirectory()) continue;
			const backupTree = catalogTreeDigest(backup);
			if (!backupTree) continue;
			const names = fs.readdirSync(/* turbopackIgnore: true */ slot);
			const incoming = path.join(slot, "dist");
			if (names.length && (names.length !== 1 || names[0] !== "dist" || !stat(incoming)?.isDirectory())) continue;
			const choice = { stage, backup, backupTree, incoming, live: path.join(root, "dist"), hasIncoming: names.length > 0 };
			const current = choices.get(id);
			if (current) current.push(choice);
			else choices.set(id, [choice]);
		} catch { /* No recognizable transaction evidence; leave the stage alone. */ }
	}
	for (const [id, stages] of choices) {
		const tree = catalog[id]!.tree, live = stages[0]!.live;
		try {
			const current = stat(live), liveTree = current?.isDirectory() ? catalogTreeDigest(live) : undefined;
			// Old snapshots from earlier publications do not compete with a
			// uniquely state-attested backup for rollback of the current swap.
			const rollback = stages.filter(stage => stage.backupTree === tree && (liveTree !== tree || stage.hasIncoming));
			const supported = rollback.length ? rollback : stages.filter(stage => liveTree === tree && stage.backupTree !== tree && !stage.hasIncoming);
			if (supported.length > 1) throw new Error("Multiple possible interrupted catalog publications; no files were moved");
			const stage = supported[0];
			if (!stage) {
				if (liveTree !== tree) throw new Error("No attested catalog backup is available; no files were moved");
				continue;
			}
			const incoming = stat(stage.incoming);
			if (liveTree === tree) {
				if (stage.backupTree === tree && incoming) publications.set(id, { ...stage, outcome: "rolled-back" });
				else if (stage.backupTree !== tree && !incoming) publications.set(id, { ...stage, outcome: "committed" });
				// With current attested bytes in place, no live recovery is needed.
				continue;
			}
			if (stage.backupTree !== tree || (current && (!liveTree || incoming)) || (!current && !incoming)) throw new Error("Catalog publication could not be identified safely; no files were moved");
			if (current) fs.renameSync(live, stage.incoming); // Keep every uncommitted byte, never overwrite a candidate.
			restoreCatalogBackup(directory, stage.backup, live, tree);
			publications.set(id, { ...stage, outcome: "rolled-back" });
		} catch (error) {
			errors[id] = `Catalog publication recovery failed: ${error instanceof Error ? error.message : String(error)}. Check the retained catalog staging folders.`;
		}
	}
	return { publications, errors };
}

/** Retire only proved transaction evidence. After a rollback, its backup is
 * redundant; retain an unproven incoming tree for inspection. */
export function retireCatalogRecovery(recovery: CatalogRecovery, tree: string, verifiedCandidate: boolean) {
	if (!stat(recovery.stage)?.isDirectory() || !stat(path.dirname(recovery.incoming))?.isDirectory() || !stat(path.dirname(recovery.live))?.isDirectory() ||
		catalogTreeDigest(recovery.live) !== tree || catalogTreeDigest(recovery.backup) !== recovery.backupTree) throw new Error("Catalog recovery evidence changed");
	if (verifiedCandidate) fs.rmSync(recovery.stage, { recursive: true, force: true });
	else if (recovery.outcome === "rolled-back") fs.rmSync(recovery.backup, { recursive: true, force: true });
}

/** Remove only the attested build. Move it out of discovery first; recheck
 * the staged tree before deletion and restore it if the evidence changed. */
export function removeCatalogFiles(directory: string, id: string, expectedTree: string, beforeCommit?: () => void) {
	const root = path.join(directory, id), dist = path.join(root, "dist");
	const stat = fs.lstatSync(root);
	if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Unsafe plugin directory");
	const stage = fs.mkdtempSync(path.join(directory, COMMUNITY_STAGE_PREFIX));
	const backup = path.join(stage, "old-dist");
	let moved = false;
	try {
		fs.renameSync(dist, backup); moved = true;
		if (catalogTreeDigest(backup) !== expectedTree) throw new Error("The installed build changed");
		beforeCommit?.();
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
