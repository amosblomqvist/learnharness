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

function copyCatalogTree(source: string, copy: string, tree: string) {
	fs.cpSync(source, copy, { recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true });
	if (catalogTreeDigest(copy) !== tree) throw new Error("Plugin build changed during copying");
}

/** Expose the complete old build in one rename without losing its witness. */
function restoreCatalogBackup(directory: string, backup: string, live: string, tree: string) {
	const scratch = fs.mkdtempSync(path.join(directory, COMMUNITY_STAGE_PREFIX)), copy = path.join(scratch, "restore");
	try {
		copyCatalogTree(backup, copy, tree);
		if (stat(live) || !stat(path.dirname(live))?.isDirectory()) throw new Error("Plugin build changed during recovery");
		fs.renameSync(copy, live);
	} finally { cleanStage(scratch); }
}

export class CatalogRollbackError extends Error {}

function stageCatalogBuild(built: string, files: ReadonlyMap<string, Buffer>): string {
	fs.mkdirSync(built, { recursive: true });
	for (const [relative, contents] of files) {
		const filename = path.join(built, relative);
		if (!filename.startsWith(built + path.sep)) throw new Error("Unsafe package file");
		fs.mkdirSync(path.dirname(filename), { recursive: true });
		fs.writeFileSync(filename, contents, { flag: "wx", mode: 0o600 });
	}
	const tree = catalogTreeDigest(built, files);
	if (!tree) throw new Error("Could not verify staged build");
	return tree;
}

/** With no live dist, attest first, then expose the build in one rename.
 * Before the rename an orphan attestation is harmless; after it there is
 * nothing left to commit. A failed rename restores only the previous state. */
export function publishCatalogInstall(directory: string, id: string, files: ReadonlyMap<string, Buffer>, retained: Pick<fs.BigIntStats, "dev" | "ino"> | undefined, attest: (stagedRoot: string, tree: string) => () => void) {
	const root = path.join(directory, id), dist = path.join(root, "dist");
	const stage = fs.mkdtempSync(path.join(directory, COMMUNITY_STAGE_PREFIX));
	// Uninterpreted scratch, not an Update's <id> recovery slot. A leftover
	// here conveys no evidence about live bytes and never fences a retry.
	const incoming = path.join(stage, ".incoming"), built = path.join(incoming, "dist");
	try {
		const tree = stageCatalogBuild(built, files);
		const restoreState = attest(incoming, tree);
		try {
			if (!stat(directory)?.isDirectory()) throw new Error("Unsafe plugin directory");
			const current = fs.lstatSync(root, { bigint: true, throwIfNoEntry: false });
			if (retained) {
				if (!current?.isDirectory() || current.dev !== retained.dev || current.ino !== retained.ino || stat(dist)) throw new Error("Retained plugin directory changed");
				fs.renameSync(built, dist); // Keep the retained root, data and siblings.
			} else {
				if (current) throw new Error("Plugin directory appeared before publication");
				fs.renameSync(incoming, root);
			}
		} catch (error) {
			try { restoreState(); }
			catch { throw new CatalogRollbackError("Rollback failed. The previous plugin state could not be restored."); }
			throw error;
		}
	} finally { cleanStage(stage); }
}

/** Staged replacement is synchronous under the host's lifecycle queue. Only
 * dist is replaced. If rollback itself fails, keep the old build for recovery. */
export function publishCatalogFiles(directory: string, id: string, files: ReadonlyMap<string, Buffer>, save: (digest: string) => void, expectedTree?: string, settle?: (committed: boolean) => boolean) {
	const root = path.join(directory, id), dist = path.join(root, "dist");
	const stage = fs.mkdtempSync(path.join(directory, COMMUNITY_STAGE_PREFIX));
	const incoming = path.join(stage, id), built = path.join(incoming, "dist"), backup = path.join(stage, "old-dist");
	let backedUp = false, published = false, scratch: string | undefined, source = built;
	try {
		const digest = stageCatalogBuild(built, files);
		// Browse has no pending ZIP. Keep its verified candidate in the
		// old stage layout as the witness for the copy being published.
		if (!settle) {
			scratch = fs.mkdtempSync(path.join(directory, COMMUNITY_STAGE_PREFIX));
			source = path.join(scratch, "dist");
			copyCatalogTree(built, source, digest);
		}
		if (expectedTree !== undefined && !fs.lstatSync(root).isDirectory()) throw new Error("Unsafe plugin directory");
		fs.renameSync(dist, backup); backedUp = true;
		if (expectedTree !== undefined && catalogTreeDigest(backup) !== expectedTree) throw new Error("The installed build changed");
		fs.renameSync(source, dist);
		published = true;
		save(digest);
	} catch (error) {
		try {
			if (published) fs.renameSync(dist, source);
			if (backedUp) {
				if (settle && expectedTree && catalogTreeDigest(backup) === expectedTree) restoreCatalogBackup(directory, backup, dist, expectedTree);
				else fs.renameSync(backup, dist);
			}
		} catch { throw new CatalogRollbackError(`Rollback failed. The previous build, if any, was retained in ${stage}.`); }
		if (!settle || settle(false)) cleanStage(stage);
		throw error;
	} finally { if (scratch) cleanStage(scratch); }
	// Never roll back a build after the attestation has committed, including
	// when pending-artifact cleanup fails. Keep backup evidence in that case.
	if (!settle || settle(true)) cleanStage(stage);
}

function stageIdentity(filename: string): string | undefined {
	const info = fs.lstatSync(filename, { bigint: true, throwIfNoEntry: false });
	return info?.isDirectory() ? `${info.dev}:${info.ino}` : undefined;
}

export interface CatalogRecovery {
	stage: string;
	stageIdentity: string;
	backup: string;
	backupTree: string;
	incoming: string;
	live: string;
	outcome: "rolled-back" | "committed";
	candidateTree?: string;
}

/** Recognize only the existing Update transaction shape. Uninstall and
 * Install/Reinstall have no <id> slot. A saved attestation identifies the old
 * build, but only separate evidence identifies new bytes. */
export function recoverCatalogPublications(directory: string, catalog: Readonly<Record<string, { tree: string }>>, coreIds: ReadonlySet<string>, policy: {
	allowCompletion: boolean;
	proveSettingsCandidate(id: string, live: string): boolean;
	commit(id: string, live: string, tree: string): void;
}) {
	const choices = new Map<string, (Omit<CatalogRecovery, "outcome" | "candidateTree" | "backupTree"> & { backupTree?: string; incomingPresent: boolean; safeSlot: boolean })[]>();
	const publications = new Map<string, CatalogRecovery>();
	const errors: Record<string, string> = Object.create(null);
	for (const name of fs.readdirSync(/* turbopackIgnore: true */ directory)) {
		if (!name.startsWith(COMMUNITY_STAGE_PREFIX) || !/^[A-Za-z0-9]{6}$/.test(name.slice(COMMUNITY_STAGE_PREFIX.length))) continue;
		try {
			const stage = path.join(/* turbopackIgnore: true */ directory, name), identity = stageIdentity(stage);
			if (!identity) continue;
			const children = fs.readdirSync(/* turbopackIgnore: true */ stage);
			const ids = children.filter(child => child !== "old-dist");
			const [id] = ids;
			if (ids.length !== 1 || !id || id.length > 80 || !PLUGIN_ID_PATTERN.test(id) || coreIds.has(id) || !Object.hasOwn(catalog, id)) continue;
			const slot = path.join(stage, id), backup = path.join(stage, "old-dist"), root = path.join(directory, id);
			if (!stat(root)?.isDirectory()) continue;
			const incoming = path.join(slot, "dist");
			const names = stat(slot)?.isDirectory() ? fs.readdirSync(/* turbopackIgnore: true */ slot) : undefined;
			const safeSlot = !!names && (names.length === 0 || (names.length === 1 && names[0] === "dist" && stat(incoming)?.isDirectory() === true));
			const backupTree = stat(backup)?.isDirectory() ? catalogTreeDigest(backup) : undefined;
			if (!children.includes("old-dist") && !safeSlot) continue; // An unrelated scratch directory or other staging flow.
			const choice = { stage, stageIdentity: identity, backup, backupTree, incoming, live: path.join(root, "dist"), incomingPresent: !!names?.length, safeSlot };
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
			const rollback = stages.filter(stage => stage.backupTree === tree && (liveTree !== tree || stage.incomingPresent));
			const supported = rollback.length ? rollback : stages.filter(stage => liveTree === tree && stage.backupTree && stage.backupTree !== tree && (!stage.incomingPresent || (stage.safeSlot && catalogTreeDigest(stage.incoming) === tree)));
			if (supported.length > 1) throw new Error("Multiple possible interrupted catalog publications; no files were moved");
			const stage = supported[0];
			if (!stage) {
				if (liveTree !== tree) throw new Error("No attested catalog backup is available; no files were moved");
				continue;
			}
			if (!stage.backupTree || !stage.safeSlot) throw new Error("Some catalog staging evidence is missing or unsafe; no files were moved");
			const candidateTree = stage.incomingPresent ? catalogTreeDigest(stage.incoming) : undefined;
			if (stage.incomingPresent && !candidateTree) throw new Error("The retained update candidate is unreadable or unsafe; no files were moved");
			const proven = { ...stage, backupTree: stage.backupTree, candidateTree };
			if (liveTree === tree) {
				publications.set(id, { ...proven, outcome: stage.backupTree === tree ? "rolled-back" : "committed" });
				continue;
			}
			if (current) {
				const exactCandidate = liveTree && (stage.incomingPresent ? liveTree === candidateTree : policy.proveSettingsCandidate(id, live));
				if (!exactCandidate) throw new Error("The live build matches neither the saved attestation nor the exact update candidate; no files were moved");
				if (policy.allowCompletion) {
					policy.commit(id, live, liveTree);
					publications.set(id, { ...proven, outcome: "committed" });
					continue;
				}
				// In Restricted, park only identified bytes. A Browse copy can
				// go into temporary scratch because its identical witness remains.
				if (stage.incomingPresent) {
					const scratch = fs.mkdtempSync(path.join(directory, COMMUNITY_STAGE_PREFIX));
					try { fs.renameSync(live, path.join(scratch, "dist")); }
					finally { cleanStage(scratch); }
				} else {
					fs.renameSync(live, stage.incoming);
					// Leaving Restricted can settle in this process without scanning
					// the slot again. Remember the digest of the bytes we just parked.
					proven.candidateTree = liveTree;
				}
			} else if (!candidateTree) {
				throw new Error("No complete update candidate is available; no files were moved");
			}
			restoreCatalogBackup(directory, stage.backup, live, tree);
			publications.set(id, { ...proven, outcome: "rolled-back" });
		} catch (error) {
			errors[id] = `The app could not verify an interrupted catalog update. ${error instanceof Error ? error.message : String(error)}. Close all hosts before inspecting the retained staging folders and plugin build.`;
		}
	}
	return { publications, errors };
}

/** Retire only identified transaction evidence after pending settlement. */
export function retireCatalogRecovery(recovery: CatalogRecovery, tree: string, verifiedCandidate: boolean) {
	const { stage, incoming, live, backup, backupTree, candidateTree } = recovery;
	const slot = path.dirname(incoming);
	const changed = () => new Error("Catalog recovery evidence changed");
	if (!stat(stage)?.isDirectory() || !stat(slot)?.isDirectory() || !stat(path.dirname(live))?.isDirectory() ||
		catalogTreeDigest(live) !== tree || catalogTreeDigest(backup) !== backupTree) throw changed();
	if (recovery.outcome === "rolled-back") {
		// The live build and old-dist both equal saved state. Do not remove
		// an altered or replaced stage, including any unexpected siblings.
		const children = fs.readdirSync(/* turbopackIgnore: true */ stage);
		const slotChildren = fs.readdirSync(/* turbopackIgnore: true */ slot);
		if (backupTree !== tree || !candidateTree || children.length !== 2 || !children.includes(path.basename(slot)) || !children.includes("old-dist") ||
			slotChildren.length !== 1 || slotChildren[0] !== "dist" || catalogTreeDigest(incoming) !== candidateTree) throw changed();
		// Move the entire stage out of the <id> recovery layout first. A
		// process exit during recursive removal must not leave a recognized
		// candidate without its old-dist witness.
		const scratch = fs.mkdtempSync(path.join(path.dirname(stage), COMMUNITY_STAGE_PREFIX));
		try {
			if (stageIdentity(stage) !== recovery.stageIdentity) throw changed();
			fs.renameSync(stage, path.join(scratch, ".retired"));
		} finally { cleanStage(scratch); }
	} else if (verifiedCandidate) fs.rmSync(stage, { recursive: true, force: true });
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
