#!/usr/bin/env node
/**
 * Version planner for the "Prepare release" workflow.
 *
 * Usage: node scripts/release/next-version.mjs --bump <patch|minor|major>
 *   --remote-tags <file> --releases <file> [--package <dir>] [--github-output <file>]
 *   [--main-version <X.Y.Z>]
 *
 * --remote-tags: output of `git ls-remote --tags origin` (only remote tags count).
 * --releases: output of `gh api --paginate --slurp repos/OWNER/REPO/releases?per_page=100`.
 * --main-version: origin/main's package.json version before the merge. When it already equals
 *   the next version (an abandoned release the pipeline made), package.json may equal it too.
 * Exit 0 on success (JSON on stdout), 1 on validation errors, 2 on bad arguments or unreadable files.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const STABLE_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const STABLE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export const BUMPS = ["patch", "minor", "major"];

/** @typedef {[number, number, number]} Semver */

/**
 * @param {string} text
 * @returns {Semver | null}
 */
export function parseVersion(text) {
	const match = STABLE_VERSION.exec(text);
	if (!match) return null;
	const parts = /** @type {Semver} */ ([Number(match[1]), Number(match[2]), Number(match[3])]);
	if (!parts.every((part) => Number.isSafeInteger(part))) throw new Error(`unsupported version ${text}: a component is larger than ${Number.MAX_SAFE_INTEGER}`);
	return parts;
}

/**
 * @param {Semver} a
 * @param {Semver} b
 * @returns {number}
 */
export function compareVersions(a, b) {
	for (let i = 0; i < 3; i += 1) {
		const diff = /** @type {number} */ (a[i]) - /** @type {number} */ (b[i]);
		if (diff !== 0) return diff;
	}
	return 0;
}

/**
 * @param {Semver} version
 * @returns {string}
 */
export function formatVersion(version) {
	return version.join(".");
}

/**
 * Tag names from `git ls-remote --tags` output; peeled `^{}` lines are dropped.
 * @param {string} text
 * @returns {string[]}
 */
export function parseRemoteTags(text) {
	/** @type {Set<string>} */
	const names = new Set();
	for (const line of text.split(/\r?\n/)) {
		const match = /^\S+\s+refs\/tags\/(\S+)$/.exec(line.trim());
		if (!match) continue;
		const name = /** @type {string} */ (match[1]);
		if (name.endsWith("^{}")) continue;
		names.add(name);
	}
	return [...names];
}

/**
 * Highest stable `vX.Y.Z` tag, compared numerically.
 * @param {string[]} tags
 * @returns {Semver | null}
 */
export function pickPrevious(tags) {
	/** @type {Semver | null} */
	let best = null;
	for (const tag of tags) {
		if (!STABLE_TAG.test(tag)) continue;
		const parsed = parseVersion(tag.slice(1));
		if (parsed && (best === null || compareVersions(parsed, best) > 0)) best = parsed;
	}
	return best;
}

/**
 * @param {Semver} previous
 * @param {string} kind
 * @returns {Semver}
 */
export function bumpVersion(previous, kind) {
	const [major, minor, patch] = previous;
	/** @type {Semver} */
	let next;
	if (kind === "major") next = [major + 1, 0, 0];
	else if (kind === "minor") next = [major, minor + 1, 0];
	else if (kind === "patch") next = [major, minor, patch + 1];
	else throw new Error(`invalid bump kind: ${kind}`);
	if (!next.every((part) => Number.isSafeInteger(part) && part <= Number.MAX_SAFE_INTEGER)) {
		throw new Error(`unsupported version: bumping ${formatVersion(previous)} by ${kind} exceeds ${Number.MAX_SAFE_INTEGER}`);
	}
	return next;
}

/** @typedef {{ tagName: string, draft: boolean }} ReleaseEntry */

/**
 * Accepts the `gh api --paginate --slurp` shape (array of pages) or one flat page.
 * @param {unknown} input
 * @returns {ReleaseEntry[]} every release, draft or not
 */
export function parseReleases(input) {
	if (!Array.isArray(input)) throw new Error("release list is not a JSON array");
	const entries = input.length > 0 && Array.isArray(input[0]) ? input.flat() : input;
	return entries.map((entry, index) => {
		const fields = entry && typeof entry === "object" ? /** @type {{ tag_name?: unknown, draft?: unknown }} */ (entry) : {};
		if (typeof fields.tag_name !== "string" || fields.tag_name === "") throw new Error(`releases[${index}]: tag_name is not a non-empty string`);
		if (typeof fields.draft !== "boolean") throw new Error(`releases[${index}]: draft is not a boolean`);
		return { tagName: fields.tag_name, draft: fields.draft };
	});
}

/**
 * @typedef {object} PlanInput
 * @property {string | undefined} bump
 * @property {string[]} remoteTags
 * @property {ReleaseEntry[]} releases
 * @property {{ packageVersion: string, lockVersion: string, lockRootVersion: string }} manifest
 * @property {string} [mainVersion] origin/main's package.json version before the merge
 */

/**
 * @param {PlanInput} input
 * @returns {{ ok: true, plan: { previousTag: string, previous: string, version: string, tag: string } } | { ok: false, errors: string[] }}
 */
export function planRelease(input) {
	/** @type {string[]} */
	const errors = [];
	const { bump, remoteTags, releases, manifest, mainVersion } = input;
	const validBump = bump !== undefined && BUMPS.includes(bump);
	if (!validBump) errors.push(`--bump must be one of ${BUMPS.join(", ")} (got ${bump === undefined ? "nothing" : JSON.stringify(bump)})`);

	if (manifest.packageVersion !== manifest.lockVersion) {
		errors.push(`package.json version ${manifest.packageVersion} does not match package-lock.json version ${manifest.lockVersion}`);
	}
	if (manifest.packageVersion !== manifest.lockRootVersion) {
		errors.push(`package.json version ${manifest.packageVersion} does not match package-lock.json packages[""].version ${manifest.lockRootVersion}`);
	}

	/** @type {Semver | null} */
	let previous = null;
	try {
		previous = pickPrevious(remoteTags);
	} catch (error) {
		return { ok: false, errors: [...errors, error instanceof Error ? error.message : String(error)] };
	}
	if (previous === null) errors.push("no stable vX.Y.Z tag found on the remote");

	if (!validBump || previous === null) return { ok: false, errors };

	/** @type {Semver} */
	let next;
	try {
		next = bumpVersion(previous, /** @type {string} */ (bump));
	} catch (error) {
		return { ok: false, errors: [...errors, error instanceof Error ? error.message : String(error)] };
	}
	const version = formatVersion(next);
	const tag = `v${version}`;

	const previousVersion = formatVersion(previous);
	// Bare-version tag names match too, as in scripts/verify-release.ts.
	const previousReleases = releases.filter(({ tagName }) => tagName === `v${previousVersion}` || tagName === previousVersion);
	if (previousReleases.length === 0 || previousReleases.some(({ draft }) => draft)) {
		errors.push(`previous release v${previousVersion} is not published: Re-run failed jobs on its run, or publish it. To abandon it, see 'Failure after the tag exists' in docs/desktop-release.md`);
	}

	/** @type {Semver | null} */
	let current = null;
	try {
		current = parseVersion(manifest.packageVersion);
	} catch (error) {
		errors.push(error instanceof Error ? error.message : String(error));
		return { ok: false, errors };
	}
	if (current === null) errors.push(`package.json version ${manifest.packageVersion} is not a stable X.Y.Z version`);
	else if (compareVersions(current, next) > 0 || (compareVersions(current, next) === 0 && mainVersion !== version)) {
		// Equal is allowed only when main already carries it: the pipeline's own bump from an abandoned release.
		errors.push(`package.json is already at ${manifest.packageVersion}: the pipeline does the bump; remove the manual bump from the branch being released`);
	}
	if (remoteTags.includes(tag)) errors.push(`tag ${tag} already exists on the remote`);
	for (const { tagName } of releases) {
		if (tagName === tag || tagName === version) errors.push(`a release with tag_name ${tagName} already exists (draft or published)`);
	}
	if (errors.length > 0) return { ok: false, errors };
	return { ok: true, plan: { previousTag: `v${previousVersion}`, previous: previousVersion, version, tag } };
}

class UsageError extends Error {}

/**
 * @param {string[]} argv
 * @returns {{ bump: string | undefined, remoteTags: string, releases: string, packageDir: string, githubOutput: string | undefined, mainVersion: string | undefined }}
 */
export function parseArgs(argv) {
	/** @type {Record<string, string>} */
	const values = {};
	const known = new Set(["--bump", "--remote-tags", "--releases", "--package", "--github-output", "--main-version"]);
	for (let i = 0; i < argv.length; i += 2) {
		const flag = /** @type {string} */ (argv[i]);
		if (!known.has(flag)) throw new UsageError(`unknown argument: ${flag}`);
		const value = argv[i + 1];
		if (value === undefined || value.startsWith("--")) throw new UsageError(`${flag} needs a value`);
		values[flag] = value;
	}
	if (!values["--remote-tags"]) throw new UsageError("--remote-tags <file> is required");
	if (!values["--releases"]) throw new UsageError("--releases <file> is required");
	return {
		bump: values["--bump"],
		remoteTags: values["--remote-tags"],
		releases: values["--releases"],
		packageDir: values["--package"] ?? process.cwd(),
		githubOutput: values["--github-output"],
		mainVersion: values["--main-version"],
	};
}

/**
 * @param {string} file
 * @returns {string}
 */
function readText(file) {
	try {
		return fs.readFileSync(file, "utf8");
	} catch (error) {
		throw new UsageError(`cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`);
	}
}

/**
 * @param {string} file
 * @returns {unknown}
 */
function readJson(file) {
	try {
		return JSON.parse(readText(file));
	} catch (error) {
		if (error instanceof UsageError) throw error;
		throw new UsageError(`${file} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
	}
}

/**
 * @param {unknown} value
 * @param {string} file
 * @returns {Record<string, unknown>}
 */
function asObject(value, file) {
	if (typeof value !== "object" || value === null || Array.isArray(value)) throw new UsageError(`${file} is not a JSON object`);
	return /** @type {Record<string, unknown>} */ (value);
}

/**
 * @param {Record<string, unknown>} object
 * @param {string} label
 * @returns {string}
 */
function versionOf(object, label) {
	if (typeof object.version !== "string") throw new UsageError(`${label} has no string version`);
	return object.version;
}

/**
 * @param {string[]} argv
 * @param {{ stdout: (text: string) => void, stderr: (text: string) => void }} io
 * @returns {number} exit code
 */
export function runCli(argv, io) {
	try {
		const args = parseArgs(argv);
		const remoteTags = parseRemoteTags(readText(args.remoteTags));
		let releases;
		try {
			releases = parseReleases(readJson(args.releases));
		} catch (error) {
			if (error instanceof UsageError) throw error;
			throw new UsageError(`${args.releases}: ${error instanceof Error ? error.message : String(error)}`);
		}
		const pkgFile = path.join(args.packageDir, "package.json");
		const lockFile = path.join(args.packageDir, "package-lock.json");
		const pkg = asObject(readJson(pkgFile), pkgFile);
		const lock = asObject(readJson(lockFile), lockFile);
		const packages = asObject(lock.packages ?? {}, `${lockFile} packages`);
		const rootEntry = asObject(packages[""] ?? {}, `${lockFile} packages[""]`);
		const result = planRelease({
			bump: args.bump,
			remoteTags,
			releases,
			mainVersion: args.mainVersion,
			manifest: {
				packageVersion: versionOf(pkg, pkgFile),
				lockVersion: versionOf(lock, lockFile),
				lockRootVersion: versionOf(rootEntry, `${lockFile} packages[""]`),
			},
		});
		if (!result.ok) {
			for (const message of result.errors) io.stderr(`error: ${message}\n`);
			return 1;
		}
		const { plan } = result;
		if (args.githubOutput) {
			try {
				fs.appendFileSync(args.githubOutput, `previous_tag=${plan.previousTag}\nversion=${plan.version}\ntag=${plan.tag}\n`);
			} catch (error) {
				throw new UsageError(`cannot write ${args.githubOutput}: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
		io.stdout(`${JSON.stringify(plan)}\n`);
		return 0;
	} catch (error) {
		if (error instanceof UsageError) {
			io.stderr(`error: ${error.message}\n`);
			return 2;
		}
		throw error;
	}
}

if (process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url))) {
	process.exitCode = runCli(process.argv.slice(2), {
		stdout: (text) => process.stdout.write(text),
		stderr: (text) => process.stderr.write(text),
	});
}
