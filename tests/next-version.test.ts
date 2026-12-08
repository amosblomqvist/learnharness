import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

import {
	bumpVersion, parseReleases, parseRemoteTags, pickPrevious, planRelease,
} from "../scripts/release/next-version.mjs";

const repoRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const script = path.join(repoRoot, "scripts", "release", "next-version.mjs");

const SHA = "a".repeat(40);
const lsRemote = (...names: string[]) => names.map((name) => `${SHA}\trefs/tags/${name}\n`).join("");
const manifest = (version = "0.8.1") => ({ packageVersion: version, lockVersion: version, lockRootVersion: version });
const published = (tagName: string) => ({ tagName, draft: false });
const draft = (tagName: string) => ({ tagName, draft: true });
const unpublished = (tag: string) =>
	`previous release ${tag} is not published: Re-run failed jobs on its run, or publish it. To abandon it, see 'Failure after the tag exists' in docs/desktop-release.md`;
const manualBump = (version: string) =>
	`package.json is already at ${version}: the pipeline does the bump; remove the manual bump from the branch being released`;

function plan(overrides: {
	bump?: string; tags?: string[]; releases?: { tagName: string; draft: boolean }[];
	manifest?: ReturnType<typeof manifest>; mainVersion?: string;
} = {}) {
	return planRelease({
		bump: "bump" in overrides ? overrides.bump : "patch",
		...(overrides.mainVersion === undefined ? {} : { mainVersion: overrides.mainVersion }),
		remoteTags: overrides.tags ?? ["v0.8.1", "v0.8.0"],
		// The previous tag's release is published unless a test says otherwise.
		releases: overrides.releases ?? [published("v0.8.1"), published("v0.8.0")],
		manifest: overrides.manifest ?? manifest(),
	});
}

describe("version selection", () => {
	it("ignores peeled, prerelease and garbage tags", () => {
		const text = lsRemote("v0.8.1", "v0.8.1^{}", "v0.9.0-beta.1", "v0.9.0^{}", "latest", "0.9.5", "v1.0") + "garbage line\n";
		const tags = parseRemoteTags(text);
		assert.ok(!tags.some((tag) => tag.endsWith("^{}")));
		assert.deepEqual(pickPrevious(tags), [0, 8, 1]);
	});

	it("picks the highest version numerically, not lexically", () => {
		assert.deepEqual(pickPrevious(["v0.9.1", "v0.10.0", "v0.2.0"]), [0, 10, 0]);
	});

	it("returns null without stable tags", () => {
		assert.equal(pickPrevious(["v1.0.0-rc.1", "foo"]), null);
	});

	it("bumps each kind", () => {
		assert.deepEqual(bumpVersion([0, 8, 1], "patch"), [0, 8, 2]);
		assert.deepEqual(bumpVersion([0, 8, 1], "minor"), [0, 9, 0]);
		assert.deepEqual(bumpVersion([0, 8, 1], "major"), [1, 0, 0]);
	});

	it("reports an unsupported version for components beyond the safe integer range", () => {
		const big = "9007199254740993";
		const tooBig = plan({ tags: [`v0.8.${big}`], releases: [] });
		assert.ok(!tooBig.ok && tooBig.errors.some((message) => /unsupported version/.test(message)));
		const max = String(Number.MAX_SAFE_INTEGER);
		const bumped = plan({ tags: [`v0.8.${max}`], releases: [published(`v0.8.${max}`)], manifest: manifest("0.8.1") });
		assert.equal(bumped.ok, false);
		assert.ok(!bumped.ok && bumped.errors.some((message) => /unsupported version/.test(message) && !/already exists/.test(message)));
		const manifestBig = plan({ manifest: manifest(`0.8.${big}`) });
		assert.ok(!manifestBig.ok && manifestBig.errors.some((message) => /unsupported version/.test(message)));
		assert.throws(() => bumpVersion([0, 8, Number.MAX_SAFE_INTEGER], "patch"), /unsupported version/);
	});

	it("flattens slurped release pages", () => {
		assert.deepEqual(parseReleases([[{ tag_name: "v1", draft: false }], [{ tag_name: "2", draft: true }]]), [
			{ tagName: "v1", draft: false }, { tagName: "2", draft: true },
		]);
		assert.throws(() => parseReleases({}));
		assert.throws(() => parseReleases([{ tag_name: "v1" }]), /draft is not a boolean/);
	});
});

describe("planRelease", () => {
	it("plans each bump", () => {
		const patch = plan();
		assert.deepEqual(patch.ok && patch.plan, { previousTag: "v0.8.1", previous: "0.8.1", version: "0.8.2", tag: "v0.8.2" });
		const minor = plan({ bump: "minor" });
		assert.equal(minor.ok && minor.plan.version, "0.9.0");
		const major = plan({ bump: "major" });
		assert.equal(major.ok && major.plan.version, "1.0.0");
	});

	it("rejects a missing or invalid bump", () => {
		for (const bump of [undefined, "huge"]) {
			const result = plan({ bump });
			assert.ok(!result.ok && result.errors.some((e) => e.includes("--bump")));
		}
	});

	it("rejects lock mismatches and reports all errors", () => {
		const result = plan({ manifest: { packageVersion: "0.8.1", lockVersion: "0.8.0", lockRootVersion: "0.7.0" } });
		assert.ok(!result.ok);
		assert.equal(result.errors.length, 2);
	});

	it("rejects a package version ahead of next", () => {
		const result = plan({ manifest: manifest("0.9.0") });
		assert.deepEqual(!result.ok && result.errors, [manualBump("0.9.0")]);
		// Even when main carries it: only an exact match with next is exempt.
		const onMain = plan({ manifest: manifest("0.9.0"), mainVersion: "0.9.0" });
		assert.deepEqual(!onMain.ok && onMain.errors, [manualBump("0.9.0")]);
	});

	it("rejects a package version equal to next (a manual bump)", () => {
		const result = plan({ manifest: manifest("0.8.2") });
		assert.deepEqual(!result.ok && result.errors, [manualBump("0.8.2")]);
	});

	it("rejects a manual bump made only on the released ref", () => {
		// main is still at the previous release; only dev carries 0.8.2.
		const result = plan({ manifest: manifest("0.8.2"), mainVersion: "0.8.1" });
		assert.deepEqual(!result.ok && result.errors, [manualBump("0.8.2")]);
	});

	it("retries an abandoned release at the same version once its draft and tag are deleted", () => {
		// main kept the pipeline's release commit for v0.8.2; its draft and tag were deleted.
		const retry = plan({ manifest: manifest("0.8.2"), mainVersion: "0.8.2" });
		assert.deepEqual(retry.ok && retry.plan, { previousTag: "v0.8.1", previous: "0.8.1", version: "0.8.2", tag: "v0.8.2" });
		// Tag deleted, draft kept: the release for the next tag still exists.
		const draftKept = plan({ manifest: manifest("0.8.2"), mainVersion: "0.8.2", releases: [published("v0.8.1"), draft("v0.8.2")] });
		assert.deepEqual(!draftKept.ok && draftKept.errors, ["a release with tag_name v0.8.2 already exists (draft or published)"]);
		// Draft deleted, tag kept: v0.8.2 is the previous tag and has no published release.
		const tagKept = plan({ tags: ["v0.8.1", "v0.8.2"], manifest: manifest("0.8.2"), mainVersion: "0.8.2" });
		assert.deepEqual(!tagKept.ok && tagKept.errors, [unpublished("v0.8.2")]);
	});

	it("accepts a package version below the previous tag", () => {
		assert.ok(plan({ manifest: manifest("0.8.0") }).ok);
	});

	it("plans past a newer remote tag whose release is published", () => {
		const result = plan({ tags: ["v0.8.1", "v0.8.2"], releases: [published("v0.8.1"), published("v0.8.2")] });
		assert.equal(result.ok && result.plan.version, "0.8.3");
	});

	it("rejects when the previous tag's release is still a draft", () => {
		const result = plan({ tags: ["v0.8.1", "v0.8.2"], releases: [published("v0.8.1"), draft("v0.8.2")] });
		assert.deepEqual(!result.ok && result.errors, [unpublished("v0.8.2")]);
	});

	it("rejects when the previous tag has no release", () => {
		const result = plan({ tags: ["v0.8.1", "v0.8.2"], releases: [published("v0.8.1")] });
		assert.deepEqual(!result.ok && result.errors, [unpublished("v0.8.2")]);
		assert.deepEqual(plan({ releases: [] }), { ok: false, errors: [unpublished("v0.8.1")] });
	});

	it("accepts a published previous release under its bare version", () => {
		assert.ok(plan({ releases: [published("0.8.1")] }).ok);
		// A draft under either name still blocks.
		assert.ok(!plan({ releases: [published("v0.8.1"), draft("0.8.1")] }).ok);
	});

	it("rejects an existing draft release with a bare version or v tag", () => {
		for (const name of ["0.8.2", "v0.8.2"]) {
			const result = plan({ releases: [published("v0.8.1"), draft(name)] });
			assert.deepEqual(!result.ok && result.errors, [`a release with tag_name ${name} already exists (draft or published)`]);
		}
	});

	it("errors without stable tags", () => {
		const result = plan({ tags: [] });
		assert.ok(!result.ok && result.errors.some((e) => e.includes("no stable")));
	});
});

describe("CLI", () => {
	function setup(options: { version?: string; lockVersion?: string; tags?: string; releases?: unknown } = {}) {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "next-version-"));
		const version = options.version ?? "0.8.1";
		const lockVersion = options.lockVersion ?? version;
		fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version }));
		fs.writeFileSync(path.join(dir, "package-lock.json"), JSON.stringify({ version: lockVersion, packages: { "": { version: lockVersion } } }));
		fs.writeFileSync(path.join(dir, "tags.txt"), options.tags ?? lsRemote("v0.8.1", "v0.8.1^{}", "v0.8.0"));
		fs.writeFileSync(path.join(dir, "releases.json"), JSON.stringify(options.releases ?? [[{ tag_name: "v0.8.1", draft: false }]]));
		return dir;
	}
	const run = (dir: string, extra: string[]) =>
		spawnSync(process.execPath, [script, "--remote-tags", path.join(dir, "tags.txt"), "--releases", path.join(dir, "releases.json"), "--package", dir, ...extra], { encoding: "utf8" });

	it("prints the plan and appends github output", () => {
		const dir = setup();
		const out = path.join(dir, "out.txt");
		fs.writeFileSync(out, "existing=1\n");
		const result = run(dir, ["--bump", "patch", "--github-output", out]);
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(JSON.parse(result.stdout), { previousTag: "v0.8.1", previous: "0.8.1", version: "0.8.2", tag: "v0.8.2" });
		assert.equal(fs.readFileSync(out, "utf8"), "existing=1\nprevious_tag=v0.8.1\nversion=0.8.2\ntag=v0.8.2\n");
	});

	it("exits 1 and prints every error", () => {
		const dir = setup({ lockVersion: "0.8.0", releases: [[{ tag_name: "v0.8.1", draft: false }], [{ tag_name: "0.8.2", draft: true }]] });
		const result = run(dir, ["--bump", "patch"]);
		assert.equal(result.status, 1);
		assert.equal(result.stdout, "");
		assert.equal(result.stderr.trim().split("\n").length, 3);
	});

	it("accepts the same version with --main-version after an abandoned release", () => {
		const dir = setup({ version: "0.8.2" });
		assert.equal(run(dir, ["--bump", "patch"]).status, 1, "without --main-version a matching package.json is a manual bump");
		const result = run(dir, ["--bump", "patch", "--main-version", "0.8.2"]);
		assert.equal(result.status, 0, result.stderr);
		assert.equal(JSON.parse(result.stdout).tag, "v0.8.2");
		assert.equal(run(dir, ["--bump", "patch", "--main-version", "0.8.1"]).status, 1);
	});

	it("exits 1 while the previous release is a draft", () => {
		const dir = setup({ releases: [[{ tag_name: "v0.8.1", draft: true }]] });
		const result = run(dir, ["--bump", "patch"]);
		assert.equal(result.status, 1);
		assert.equal(result.stderr, `error: ${unpublished("v0.8.1")}\n`);
	});

	it("exits 1 for a missing bump", () => {
		assert.equal(run(setup(), []).status, 1);
	});

	it("exits 2 for bad arguments and unreadable files", () => {
		const dir = setup();
		assert.equal(spawnSync(process.execPath, [script, "--bump", "patch"], { encoding: "utf8" }).status, 2);
		assert.equal(spawnSync(process.execPath, [script, "--nope", "x"], { encoding: "utf8" }).status, 2);
		fs.rmSync(path.join(dir, "tags.txt"));
		assert.equal(run(dir, ["--bump", "patch"]).status, 2);
	});
});
