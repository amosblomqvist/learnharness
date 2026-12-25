import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import fsDefault, * as fs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { test, type TestContext } from "node:test";
import { crc32, deflateRawSync } from "node:zlib";
import { COMMUNITY_FEED_URL, COMMUNITY_README_IMAGE_LIMIT, COMMUNITY_README_LIMIT, COMMUNITY_README_MARKDOWN_LIMIT, communityReadmeAsset, communityReadmeImagePath, communityRepositoryFile, communityListingReport, communityReleaseAsset, compatibleCommunityRelease, parseCommunityFeed, parseCommunityReadme, type CommunityRelease } from "../src/core/community-catalog.ts";
import { createCommunityPluginCatalog } from "../src/server/community-plugin-catalog.ts";
import { communityReadmeReferences } from "../src/server/community-readme-references.ts";
import { createPluginHost, type PluginHostDependencies } from "../src/server/plugin-host.ts";
import { createPluginTransport } from "../src/server/plugin-transport.ts";
import { readCommunityPluginZip } from "../src/server/community-plugin-zip.ts";
import { verifyCommunityPluginPackage } from "../src/server/community-plugin-package.ts";
import { publishCatalogFiles, removeCatalogFiles } from "../src/server/community-plugin-files.ts";
import coreIds from "../core-plugins.json";
import { recoverPluginTaskRecords } from "../src/store/plugin-task-records.ts";
import { communityReleaseAsset as releaseAsset080, compatibleCommunityRelease as compatibleRelease080, parseCommunityFeed as parseFeed080 } from "./fixtures/community-catalog-v0.8.0/community-catalog.ts";

const id = "fixture-plugin", repo = "example/fixture-plugin";
const manifest = (version: string, extra = {}) => JSON.stringify({ id, version, name: "Fixture plugin", minAppVersion: "0.7.0", apiVersion: 1, backend: "backend.cjs", main: "main.js", ...extra });
const backend = (value: string) => `exports.activate = ctx => { ctx.handle('proof', () => ${JSON.stringify(value)}); ctx.cleanup(() => ctx.learning.history.push('cleanup')); };`;
const frontend = "export function activate() {}";
// A small, ordinary static PNG for the image transport fixture.
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+W7ZkAAAAASUVORK5CYII=", "base64");

function zip(entries: [string, string, number?][], descriptors = false) {
	const [locals, records] = [[], []] as Buffer[][];
	let offset = 0;
	for (const [name, value, mode = 0x81a4] of entries) {
		const filename = Buffer.from(name), payload = Buffer.from(value), checksum = crc32(payload);
		const compressed = deflateRawSync(payload), flags = descriptors ? 8 : 0;
		const local = Buffer.alloc(30), central = Buffer.alloc(46), descriptor = Buffer.alloc(descriptors ? 16 : 0);
		local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(flags, 6); local.writeUInt16LE(8, 8); local.writeUInt16LE(filename.length, 26);
		if (descriptors) { descriptor.writeUInt32LE(0x08074b50); descriptor.writeUInt32LE(checksum, 4); descriptor.writeUInt32LE(compressed.length, 8); descriptor.writeUInt32LE(payload.length, 12); }
		else { local.writeUInt32LE(checksum, 14); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(payload.length, 22); }
		central.writeUInt32LE(0x02014b50); central.writeUInt16LE(0x314, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(flags, 8); central.writeUInt16LE(8, 10);
		central.writeUInt32LE(checksum, 16); central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(payload.length, 24);
		central.writeUInt16LE(filename.length, 28); central.writeUInt32LE(mode * 65536, 38); central.writeUInt32LE(offset, 42);
		locals!.push(local, filename, compressed, descriptor); records!.push(central, filename); offset += local.length + filename.length + compressed.length + descriptor.length;
	}
	const central = Buffer.concat(records!), end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
	return Buffer.concat([...locals!, central, end]);
}
function build(version = "1.0.0", prefix = "", extra: [string, string, number?][] = [], manifestText = manifest(version)) {
	return zip([[`${prefix}manifest.json`, manifestText], [`${prefix}main.js`, frontend], [`${prefix}backend.cjs`, backend(version)], ...extra], true);
}
function release(bytes: Buffer, version = "1.0.0") {
	return { version, minAppVersion: "0.7.0", apiVersion: 1, publishedAt: "2026-11-26T01:00:00Z", tag: `v${version}`, asset: "fixture.zip", sha256: createHash("sha256").update(bytes).digest("hex") };
}
const DAY = 24 * 60 * 60 * 1000;
const flushUpdates = () => new Promise<void>(resolve => setImmediate(resolve));
function automaticClock() {
	let now = 0;
	const timers = new Map<() => void, number>();
	return {
		now: () => now,
		schedule(run: () => void, delay: number) {
			const timer = () => run();
			timers.set(timer, now + delay);
			return () => { timers.delete(timer); };
		},
		async advance(ms = 0) {
			now += ms;
			for (let i = 0; i < 20; i++) {
				await flushUpdates();
				const ready = [...timers].filter(([, due]) => due <= now).sort((a, b) => a[1] - b[1]);
				if (!ready.length) return;
				const [run] = ready[0]!;
				timers.delete(run);
				run();
			}
			assert.fail("automatic update timers did not settle");
		},
	};
}
function fixture(t: TestContext) {
	const root = fs.mkdtempSync(path.join(tmpdir(), "lh-catalog-test-"));
	const directory = path.join(root, "plugins"), core = path.join(root, "core"), state = path.join(root, "plugins-state.json");
	const history: string[] = [];
	const hooks: { enter?: () => void; pending?: Promise<void>; recover?: () => Record<string, string> } = {};
	const modeEvents: boolean[] = [], installationErrors: Record<string, string> = {};
	const clock = automaticClock();
	const deps: PluginHostDependencies = { directory, appVersion: "0.7.0", installationErrors, automaticUpdateClock: clock, recoverTaskRecords: () => hooks.recover?.() ?? {}, onChange: mode => modeEvents.push(mode), core: { directory: core, dataDirectory: path.join(root, "core-data"), ids: ["official"] },
		createServices: () => { history.push("activate"); return { learning: { history, hooks }, agents: { dispose() {} }, workers: { dispose() {} } } as never; } };
	const hosts = new Set<ReturnType<typeof createPluginHost>>();
	function newHost() { const h = createPluginHost(deps); hosts.add(h); return h; }
	let host = newHost();
	t.after(async () => { await Promise.all([...hosts].map(h => h.dispose())); fs.rmSync(root, { recursive: true, force: true }); });
	let bytes: Buffer = build();
	let current: CommunityRelease = release(bytes), delisted = false;
	let repository = repo, moreReleases: CommunityRelease[] = [];
	const additionalBuilds = new Map<string, { bytes: Buffer; release: CommunityRelease }>();
	const network: { feed?: (normal: Response, signal: AbortSignal) => Promise<Response>; asset?: (normal: Response, signal: AbortSignal) => Promise<Response> } = {};
	let downloadCount: unknown, releaseIcon: unknown;
	let assetResponse: Response | undefined, readmeResponse: Response | undefined, imageResponse: Response | undefined;
	const snapshot = { repository: repo, commit: "a".repeat(40), path: "README.md", markdown: "# Fixture README\n\n![Screenshot](screenshot.png)" };
	const fetched: string[] = [];
	const catalog = createCommunityPluginCatalog({ appVersion: deps.appVersion, coreIds: ["official"], getHost: async () => { await host.initialize({ backgroundCommunity: true }); return host; }, fetch: async (input, options) => {
		const url = String(input); fetched.push(url);
		assert.equal(options?.credentials, "omit");
		assert.equal(options?.redirect, "manual");
		if (url === COMMUNITY_FEED_URL) {
			const plugins = delisted ? [] : [{ id, name: "Fixture plugin", author: "Example", description: "A test fixture", repository, downloadCount, releases: [{ ...current, icon: releaseIcon }, ...moreReleases] }];
			for (const [pluginId, entry] of additionalBuilds) plugins.push({ id: pluginId, name: pluginId, author: "Example", description: "Another fixture", repository: `example/${pluginId}`, downloadCount: undefined, releases: [{ ...entry.release, icon: undefined }] });
			const normal = Response.json({ schemaVersion: 1, plugins });
			return network.feed?.(normal, options!.signal!) ?? normal;
		}
		for (const [pluginId, entry] of additionalBuilds) {
			if (url !== `https://github.com/example/${pluginId}/releases/download/${entry.release.tag}/${entry.release.asset}`) continue;
			const normal = new Response(Uint8Array.from(entry.bytes));
			return network.asset?.(normal, options!.signal!) ?? normal;
		}
		if (url === communityReadmeAsset(id, current.sha256)) return readmeResponse ?? Response.json(snapshot);
		if (current.readme && url === communityRepositoryFile(repo, current.readme.commit, current.readme.path)) return readmeResponse ?? new Response(snapshot.markdown);
		if (current.readme && url === communityRepositoryFile(repo, current.readme.commit, "docs/screenshot.png")) return imageResponse ?? new Response(Uint8Array.from(png));
		assert.equal(url, `https://github.com/${repository}/releases/download/${current.tag}/${current.asset}`);
		const normal = assetResponse ?? new Response(Uint8Array.from(bytes));
		return network.asset?.(normal, options!.signal!) ?? normal;
	} });
	deps.readCommunityCatalog = catalog.readFeed;
	deps.downloadCommunityUpdate = catalog.downloadUpdate;
	const request = () => new Request("http://localhost/api/plugin-catalog");
	return { directory, core, state, history, hooks, fetched, modeEvents, installationErrors, network, clock, get host() { return host; },
		pending: path.join(root, "plugin-updates", `${id}.pending`),
		failed: path.join(root, "plugin-updates", `${id}.failed`),
		async restart(backgroundCommunity = false) { await host.dispose(); host = newHost(); await host.initialize({ backgroundCommunity }); },
		updateSettings(pluginId = id) { return catalog.updateSettings(pluginId, request()); },
		setAutomatic(automaticUpdates: boolean, pluginId = id) { return catalog.setAutomaticUpdates(pluginId, new Request(request(), { method: "PUT", body: JSON.stringify({ automaticUpdates }) })); },
		stage(sha256 = current.sha256, pluginId = id) { return catalog.stageUpdate(pluginId, new Request(request(), { method: "POST", body: JSON.stringify({ sha256 }) })); },
		setFeed(repositoryName = repo, extra: CommunityRelease[] = []) { repository = repositoryName; moreReleases = extra; delisted = false; },
		async browse() { const response = await catalog.list(request()); return { status: response.status, body: await response.json() }; },
		install(action = "Install", sha256 = current.sha256, pluginId = id) { return catalog.install(pluginId, new Request(request(), { method: "POST", body: JSON.stringify({ action, sha256 }) })); },
		uninstall(revision = host.list().find(p => p.id === id)?.revision ?? "a".repeat(64), repository = repo) { return catalog.uninstall(id, new Request(request(), { method: "DELETE", body: JSON.stringify({ revision, repository }) })); },
		setBuild(zipBytes: Buffer, version?: string) { bytes = zipBytes; current = release(bytes, version); },
		setAdditionalBuild(pluginId: string, version: string) {
			const bytes = build(version, "", [], manifest(version, { id: pluginId })), pin = release(bytes, version);
			additionalBuilds.set(pluginId, { bytes, release: pin });
			return pin;
		},
		setResponse(response?: Response) { assetResponse = response; }, delist() { delisted = true; },
		setDownloadCount(value: unknown) { downloadCount = value; },
		setReleaseIcon(value: unknown) { releaseIcon = value; },
		readme(sha256 = current.sha256, pluginId = id) { return catalog.readme(pluginId, new Request(`${request().url}/${pluginId}?sha256=${sha256}`)); },
		setReadme(response?: Response) { readmeResponse = response; }, snapshot,
		pinReadme(commit = snapshot.commit, path = "docs/README.md") { current = { ...current, readme: { commit, path } }; },
		readmeImage(path = "docs/screenshot.png", sha256 = current.sha256, source = { repository: repo, commit: current.readme?.commit ?? snapshot.commit, readmePath: current.readme?.path ?? "docs/README.md" }) { return catalog.readmeImage(id, new Request(`${request().url}/${id}/image?${new URLSearchParams({ path, sha256, ...source })}`)); },
		setImage(response?: Response) { imageResponse = response; },
	};
}

test("compatible release selection and listing reports work without a local catalog", () => {
	const listing = { id, repository: repo, name: "Fixture", author: "Example", description: "Fixture", releases: [release(build("2.0.0"), "2.0.0"), { ...release(build("3.0.0"), "3.0.0"), minAppVersion: "0.8.0" }, release(build())] };
	const { plugins: [plugin] } = parseCommunityFeed({ schemaVersion: 1, plugins: [listing] }, coreIds);
	assert.equal(compatibleCommunityRelease(plugin!, "0.6.1", 1), null);
	assert.equal(compatibleCommunityRelease(plugin!, "0.7.0", 2), null);
	assert.equal(compatibleCommunityRelease(plugin!, "0.7.0", 1)?.version, "2.0.0");
	assert.equal(compatibleCommunityRelease(plugin!, "0.8.0", 1)?.version, "3.0.0");
	const report = new URL(communityListingReport(plugin!));
	assert.equal(report.pathname, "/amosblomqvist/learnharness/issues/new");
	assert.equal(report.searchParams.get("labels"), "community-plugin");
	assert.match(report.searchParams.get("body")!, /Plugin ID: fixture-plugin\nSource: https:\/\/github.com\/example\/fixture-plugin/);
	assert.throws(() => parseCommunityFeed({ schemaVersion: 1, plugins: [{ ...listing, repository: "../bad" }] }));
	assert.throws(() => parseCommunityFeed({ schemaVersion: 1, plugins: [listing, listing] }));
	assert.throws(() => parseCommunityFeed({ schemaVersion: 1, plugins: [{ ...listing, id: coreIds[0] }] }, coreIds));
});

test("download count is advisory: only nonnegative safe integers survive parsing", () => {
	const listing = { id, repository: repo, name: "Fixture", author: "Example", description: "Fixture", releases: [release(build())] };
	const parse = (downloadCount: unknown) => parseCommunityFeed({ schemaVersion: 1, plugins: [{ ...listing, downloadCount }] }).plugins[0];
	for (const count of [0, 1, 1500, Number.MAX_SAFE_INTEGER]) assert.deepEqual(parse(count), { ...listing, downloadCount: count });
	for (const count of [undefined, null, false, "1500", {}, [], -1, 1.5, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN]) assert.deepEqual(parse(count), listing);
});

test("release icons are advisory: bounded Lucide names survive, but malformed values do not invalidate releases", () => {
	const candidate = release(build());
	const listing = { id, repository: repo, name: "Fixture", author: "Example", description: "Fixture" };
	const parse = (icon: unknown) => parseCommunityFeed({ schemaVersion: 1, plugins: [{ ...listing, releases: [{ ...candidate, icon }] }] }).plugins[0]!.releases[0];
	for (const name of ["book-open", "unknown-next-pack-icon", "x".repeat(64)]) assert.deepEqual(parse(name), { ...candidate, icon: name });
	for (const invalid of [undefined, null, 1, {}, "", "BookOpen", "book-open\n", " book-open", "book--open", "x".repeat(65), "https://example.invalid/icon.svg", "<svg />"]) assert.deepEqual(parse(invalid), candidate);
});

test("the released 0.8.0 consumer ignores advisory metadata and keeps the same compatible release and pins", () => {
	const pinned = { ...release(build()), readme: { commit: "b".repeat(40), path: "docs/README.md" } };
	const future = { ...release(build("2.0.0"), "2.0.0"), minAppVersion: "1.0.0" };
	const listing = { id, repository: repo, name: "Fixture", author: "Example", description: "Fixture", releases: [future, pinned] };
	const decorated = { ...pinned, icon: "book-open" };
	const feed = { schemaVersion: 1, plugins: [{ ...listing, downloadCount: 1234, releases: [{ ...future, icon: "telescope" }, decorated] }] };
	const old = parseFeed080(feed).plugins[0]!;
	const current = parseCommunityFeed(feed).plugins[0]!;
	assert.deepEqual(old, listing);
	assert.deepEqual(current, feed.plugins[0]);
	const oldRelease = compatibleRelease080(old, "0.8.0", 1)!;
	const currentRelease = compatibleCommunityRelease(current, "0.8.0", 1)!;
	assert.deepEqual(oldRelease, pinned);
	assert.deepEqual(currentRelease, decorated);
	assert.equal(communityReleaseAsset(current, currentRelease), releaseAsset080(old, oldRelease));
});

test("Browse offers advisory metadata without changing install admission or ZIP selection", async t => {
	const f = fixture(t);
	f.setBuild(build("1.0.0", "", [], manifest("1.0.0", { icon: "graduation-cap" })));
	f.setDownloadCount(0);
	f.setReleaseIcon("book-open");
	assert.equal((await f.browse()).status, 409);
	assert.deepEqual(f.fetched, []);
	await f.host.setCommunityEnabled(true);
	const { body } = await f.browse();
	assert.equal(body.offers[0].listing.downloadCount, 0);
	assert.equal(body.offers[0].release.icon, "book-open");
	assert.equal(body.offers[0].action, "Install");
	f.setDownloadCount("malformed");
	f.setReleaseIcon("https://example.invalid/icon.svg");
	assert.equal((await f.install()).status, 200);
	assert.deepEqual(f.fetched, [COMMUNITY_FEED_URL, COMMUNITY_FEED_URL, `https://github.com/${repo}/releases/download/v1.0.0/fixture.zip`]);
	const installed = f.host.list().find(plugin => plugin.id === id);
	assert.equal(installed?.enabled, false);
	assert.equal(installed?.manifest?.icon, "graduation-cap", "the ZIP manifest, not the feed icon, is installed");
});

test("README is fetched only for the chosen compatible release from the website; failures are isolated", async t => {
	const f = fixture(t);
	assert.equal((await f.readme()).status, 409); assert.deepEqual(f.fetched, []);
	await f.host.setCommunityEnabled(true);
	const { body } = await f.browse(); assert.deepEqual(f.fetched, [COMMUNITY_FEED_URL]);
	const release = body.offers[0].release;
	assert.equal((await f.readme("bad")).status, 400);
	assert.equal((await f.readme(release.sha256, "../bad")).status, 400);
	assert.equal((await f.readme("f".repeat(64))).status, 409);
	assert.deepEqual(await (await f.readme()).json(), f.snapshot);
	assert.equal(f.fetched.at(-1), communityReadmeAsset(id, release.sha256));
	for (const value of [{ ...f.snapshot, repository: "other/repo" }, { ...f.snapshot, path: "../README.md" }, { ...f.snapshot, commit: "main" }, { ...f.snapshot, markdown: "é".repeat(65537) }]) {
		f.setReadme(Response.json(value)); assert.equal((await f.readme()).status, 503);
	}
	f.setReadme(new Response("x".repeat(COMMUNITY_README_LIMIT + 1))); assert.equal((await f.readme()).status, 503);
	f.setReadme(new Response(null, { status: 302, headers: { location: "https://example.org/README" } })); assert.equal((await f.readme()).status, 503);
	const missing = { ...f.snapshot, path: null, markdown: null };
	f.setReadme(Response.json(missing)); assert.deepEqual(await (await f.readme()).json(), missing);
	assert.throws(() => parseCommunityReadme({ ...missing, path: "README.md" }));
	assert.equal((await f.install()).status, 200, "README is not install authority");
});

test("pinned README source is optional and uses a canonical commit and repository path", () => {
	const readme = { commit: "a".repeat(40), path: "docs/README.md" };
	const listing = { id, repository: repo, name: "Fixture", author: "Example", description: "Fixture", releases: [{ ...release(build()), readme }] };
	const parse = (value: unknown) => parseCommunityFeed({ schemaVersion: 1, plugins: [value] });
	assert.deepEqual(parse(listing).plugins[0]!.releases[0]!.readme, readme);
	for (const value of [{ ...readme, commit: "main" }, { ...readme, path: "" }, { ...readme, path: "../README.md" }, null]) {
		assert.throws(() => parse({ ...listing, releases: [{ ...release(build()), readme: value }] }));
	}
	assert.equal(communityReadmeImagePath(repo, readme, "screenshot.png"), "docs/screenshot.png");
	assert.equal(communityReadmeImagePath(repo, readme, "../assets/Screen%20shot.jpg"), "assets/Screen shot.jpg");
	assert.equal(communityReadmeImagePath(repo, readme, communityRepositoryFile(repo, readme.commit, "docs/screenshot.png")), "docs/screenshot.png");
	for (const source of ["https://example.org/screenshot.png", "https://github.com/example/other/blob/main/screenshot.png", "https://github.com/example/fixture-plugin/blob/main/screenshot.png", "screenshot.svg", "README.md", "screenshot.png?raw=true"]) assert.equal(communityReadmeImagePath(repo, readme, source), undefined, source);
});

test("pinned README and repository images are fetched on demand, with bounded text and raster responses", async t => {
	const f = fixture(t);
	assert.equal((await f.readmeImage()).status, 409);
	await f.host.setCommunityEnabled(true);
	assert.equal((await f.readmeImage()).status, 404, "old website snapshots do not enable image fetching");
	f.pinReadme();
	const { body } = await f.browse();
	assert.deepEqual(body.offers[0].release.readme, { commit: f.snapshot.commit, path: "docs/README.md" });
	assert.deepEqual(await (await f.readme()).json(), { ...f.snapshot, path: "docs/README.md", images: ["docs/screenshot.png"] });
	assert.equal(f.fetched.at(-1), communityRepositoryFile(repo, f.snapshot.commit, "docs/README.md"));
	const image = await f.readmeImage();
	assert.equal(image.status, 200);
	assert.equal(image.headers.get("content-type"), "image/png");
	assert.equal(image.headers.get("x-content-type-options"), "nosniff");
	assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
	assert.equal(f.fetched.at(-1), communityRepositoryFile(repo, f.snapshot.commit, "docs/screenshot.png"));
	const before = f.fetched.length;
	assert.equal((await f.readmeImage("README.md")).status, 400);
	assert.equal(f.fetched.length, before);
	assert.equal((await f.readmeImage(undefined, "f".repeat(64))).status, 409);
	const n = f.fetched.length;
	assert.equal((await f.readmeImage("docs/unreferenced.png")).status, 404);
	assert.deepEqual(f.fetched.slice(n), [COMMUNITY_FEED_URL], "unreferenced files aren't downloaded");
	f.setReadme(new Response("x".repeat(COMMUNITY_README_MARKDOWN_LIMIT + 1)));
	assert.equal((await f.readme()).status, 503);
	f.setReadme(new Response(Uint8Array.of(255)));
	assert.equal((await f.readme()).status, 503);
	f.setImage(new Response("not an image")); assert.equal((await f.readmeImage()).status, 404);
	f.setImage(new Response(new Uint8Array(COMMUNITY_README_IMAGE_LIMIT + 1))); assert.equal((await f.readmeImage()).status, 404);
	const tooLarge = Buffer.from(png); tooLarge.writeUInt32BE(5000, 16);
	f.setImage(new Response(Uint8Array.from(tooLarge))); assert.equal((await f.readmeImage()).status, 404);
	f.setImage(new Response(null, { status: 302, headers: { location: "https://example.org/image.png" } })); assert.equal((await f.readmeImage()).status, 404);
	assert.equal(f.fetched.at(-1), communityRepositoryFile(repo, f.snapshot.commit, "docs/screenshot.png"));
	assert.equal((await f.install()).status, 200, "documentation failures never block package installation");
	f.delist(); assert.equal((await f.readmeImage()).status, 409);
});

test("image authority is bound to the displayed README across metadata-only feed changes", async t => {
	const f = fixture(t);
	await f.host.setCommunityEnabled(true);
	f.pinReadme();
	const displayed = await (await f.readme()).json();
	const identity = { repository: displayed.repository, commit: displayed.commit, readmePath: displayed.path };
	assert.equal((await f.readmeImage(undefined, undefined, identity)).status, 200);
	f.pinReadme("b".repeat(40)); // Same release ZIP, corrected documentation pin.
	const before = f.fetched.length;
	assert.equal((await f.readmeImage(undefined, undefined, identity)).status, 409);
	assert.deepEqual(f.fetched.slice(before), [COMMUNITY_FEED_URL], "stale documentation cannot fetch an image from the replacement pin");
	assert.equal((await f.readme()).status, 200);
	assert.equal((await f.readmeImage()).status, 200);
});

test("referenced-image authority ignores source examples and limits distinct paths", async t => {
	const source = { commit: "a".repeat(40), path: "docs/README.md" };
	const markdown = ["![First][ref]", "[ref]: screenshot.png", '<p><img src="second.png" /></p>', "`![Example](example.png)`", "```md\n![Example](example2.png)\n```", "<!-- <img src=\"comment.png\"> -->", "![External](https://example.org/image.png)", ...Array.from({ length: 14 }, (_, i) => `![Shot ${i}](shot-${i}.png)`)].join("\n\n");
	const paths = communityReadmeReferences(repo, source, markdown);
	assert.deepEqual(paths, ["docs/screenshot.png", "docs/second.png", ...Array.from({ length: 10 }, (_, i) => `docs/shot-${i}.png`)]);
	const f = fixture(t); await f.host.setCommunityEnabled(true); f.pinReadme();
	f.setReadme(new Response(markdown));
	assert.deepEqual((await (await f.readme()).json()).images, paths);
	const before = f.fetched.length;
	assert.equal((await f.readmeImage("docs/shot-10.png")).status, 404);
	assert.deepEqual(f.fetched.slice(before), [COMMUNITY_FEED_URL], "thirteenth distinct path is not downloaded");
});

test("global off migrates only execution; explicit opt-in resumes previously enabled community and leaves Core alone", async t => {
	const f = fixture(t);
	const add = (dir: string, pluginId: string) => {
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "manifest.json"), manifest("1.0.0", { id: pluginId }));
		fs.writeFileSync(path.join(dir, "backend.cjs"), backend(pluginId));
		fs.writeFileSync(path.join(dir, "main.js"), frontend);
	};
	add(path.join(f.directory, id, "dist"), id); add(path.join(f.core, "official"), "official");
	fs.writeFileSync(f.state, JSON.stringify({ version: 1, enabled: { [id]: true, official: true } }));
	await f.host.initialize();
	assert.equal(f.host.communityEnabled(), false); assert.deepEqual(f.history, ["activate"]);
	assert.equal(await f.host.call("official", "proof"), "official");
	await assert.rejects(f.host.setEnabled(id, true), /are off/);
	assert.equal((await f.browse()).status, 409); assert.deepEqual(f.fetched, []);
	await f.host.setCommunityEnabled(true); assert.equal(await f.host.call(id, "proof"), id);
	await f.host.setCommunityEnabled(false); assert.deepEqual(f.history, ["activate", "activate", "cleanup"]);
	assert.equal(await f.host.call("official", "proof"), "official");
	await assert.rejects(f.host.call(id, "proof"), /disabled/);
	assert.throws(() => f.host.asset(id, ["main.js"]), /disabled/);
	await f.restart(); assert.equal(f.host.communityEnabled(), false);
	assert.equal(f.host.list().find(p => p.id === id)?.enabled, false);
	await f.host.setCommunityEnabled(true); await f.restart(); assert.equal(await f.host.call(id, "proof"), id);
});

test("Off fences immediately even when writing Restricted mode fails, with persistent restart warning and a retry", async t => {
	const f = fixture(t);
	await f.host.setCommunityEnabled(true); assert.equal((await f.install()).status, 200);
	await f.host.setEnabled(id, true);
	assert.equal(await f.host.call(id, "proof"), "1.0.0");
	const rename = fsDefault.renameSync;
	const mocked = t.mock.method(fsDefault, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
		if (to === f.state) throw new Error("synthetic disk write failure");
		return rename(from, to);
	});
	syncBuiltinESMExports();
	try {
		const transport = createPluginTransport({ getHost: async () => f.host, directory: f.directory });
		const response = await transport.setCommunityEnabled(new Request("http://localhost/api/plugins", { method: "PUT", body: '{"enabled":false}' }));
		assert.equal(response.status, 500);
		assert.match((await response.json()).error, /off in this process.*could not be saved.*may resume after restart/);
		assert.equal(f.host.communityEnabled(), false);
		assert.equal(f.modeEvents.at(-1), false);
		assert.throws(() => f.host.asset(id, ["main.js"]), /disabled/);
		await assert.rejects(f.host.call(id, "proof"), /disabled/);
		assert.ok(f.history.includes("cleanup"));
		const body = await (await transport.list()).json();
		assert.equal(body.communityEnabled, false); assert.match(body.communityModeError, /may resume after restart/);
		assert.equal(body.plugins.find((p: { id: string }) => p.id === id).enabled, false);
		assert.equal(JSON.parse(fs.readFileSync(f.state, "utf8")).communityEnabled, true, "warn honestly about durable state");
	} finally { mocked.mock.restore(); syncBuiltinESMExports(); }
	await f.host.setCommunityEnabled(false);
	assert.equal(f.host.communityModeError(), undefined);
	await f.restart(); assert.equal(f.host.communityEnabled(), false);
});

for (const explicit of [false, true]) test(`a stuck community cleanup only gates its own package (${explicit ? "individual disable" : "global Off"})`, { timeout: 3000 }, async t => {
	const f = fixture(t);
	let releaseCleanup!: () => void;
	f.hooks.pending = new Promise<void>(resolve => { releaseCleanup = resolve; });
	const add = (pluginId: string, code: string) => {
		const dir = pluginId === "official" ? path.join(f.core, pluginId) : path.join(f.directory, pluginId, "dist");
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "manifest.json"), manifest("1.0.0", { id: pluginId }));
		fs.writeFileSync(path.join(dir, "main.js"), frontend); fs.writeFileSync(path.join(dir, "backend.cjs"), code);
	};
	add("official", backend("core"));
	add("a-stuck", `exports.activate = ctx => { const {hooks,history}=ctx.learning; history.push('stuck admitted'); ctx.handle('proof',()=>1); ctx.cleanup(async()=>{history.push('stuck stopping'); await hooks.pending; history.push('stuck stopped');}); };`);
	add("b-other", `exports.activate = ctx => { ctx.handle('proof',()=>2); ctx.cleanup(()=>ctx.learning.history.push('other stopped')); };`);
	fs.writeFileSync(f.state, JSON.stringify({ version:1, communityEnabled:true, enabled:{official:true,"a-stuck":true,"b-other":true} }));
	try {
		await f.host.initialize();
		if (explicit) {
			const transport = createPluginTransport({ getHost: async () => f.host, directory: f.directory });
			assert.equal((await transport.setEnabled("a-stuck", new Request("http://localhost/api/plugins/a-stuck", { method:"PUT", body:'{"enabled":false}' }))).status, 200, "individual disable does not wait for cleanup");
		}
		await f.host.setCommunityEnabled(false, { background: true });
		assert.ok(f.history.includes("stuck stopping"));
		assert.ok(f.history.includes("other stopped"));
		await f.host.setEnabled("official", false); await f.host.setEnabled("official", true);
		assert.equal(await f.host.call("official", "proof"), "core");
		await f.host.refresh();
		await f.host.setCommunityEnabled(true);
		assert.equal(await f.host.call("b-other", "proof"), 2);
		await assert.rejects(f.host.setEnabled("a-stuck", true), /still stopping/);
		assert.equal(f.history.filter(v => v === "stuck admitted").length, 1);
		releaseCleanup(); await new Promise<void>(resolve => setImmediate(resolve)); await f.host.refresh();
		if (explicit) await f.host.setEnabled("a-stuck", true);
		assert.equal(await f.host.call("a-stuck", "proof"), 1);
		assert.equal(f.history.filter(v => v === "stuck admitted").length, 2);
	} finally { releaseCleanup(); }
});

test("crash staging directories remain invisible to bootstrap and host discovery, even with an old recovery diagnostic", async t => {
	const f = fixture(t), stage = ".catalog-stage-retained";
	const file = path.join(f.directory, stage, "old-dist", "manifest.json");
	fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, "retained evidence");
	assert.deepEqual(recoverPluginTaskRecords(f.directory), {});
	f.installationErrors[stage] = "old recovery diagnostic";
	await f.host.initialize(); await f.host.refresh();
	assert.equal(f.host.list().some(p => p.id === stage), false);
	assert.equal(fs.readFileSync(file, "utf8"), "retained evidence");
});

for (const startup of [false, true]) test(`global Off fences an unfinished saved activation and keeps Core usable (${startup ? "startup" : "opt-in"})`, { timeout: 3000 }, async t => {
	const f = fixture(t);
	let entered!: () => void, releasePending!: () => void;
	const began = new Promise<void>(resolve => { entered = resolve; });
	f.hooks.enter = entered;
	f.hooks.pending = new Promise<void>(resolve => { releasePending = resolve; });
	const add = (pluginId: string, code: string) => {
		const target = pluginId === "official" ? path.join(f.core, pluginId) : path.join(f.directory, pluginId, "dist");
		fs.mkdirSync(target, { recursive: true });
		fs.writeFileSync(path.join(target, "manifest.json"), manifest("1.0.0", { id: pluginId }));
		fs.writeFileSync(path.join(target, "main.js"), frontend);
		fs.writeFileSync(path.join(target, "backend.cjs"), code);
	};
	add("official", backend("core"));
	add("a-ready", backend("ready"));
	add("b-paused", `exports.activate = async ctx => {
		const { hooks, history } = ctx.learning;
		ctx.cleanup(() => history.push('paused cleanup'));
		hooks.enter(); await hooks.pending;
		try { ctx.handle('late', () => 'not admitted'); } catch { history.push('late registration refused'); }
		return () => history.push('late cleanup');
	};`);
	add("c-after", "exports.activate = ctx => ctx.learning.history.push('unexpected later activation');");
	const enabled = { official: true, "a-ready": true, "b-paused": true, "c-after": true };
	fs.writeFileSync(f.state, JSON.stringify({ version: 1, enabled, communityEnabled: startup }));
	await f.host.initialize({ backgroundCommunity: true });
	const transport = createPluginTransport({ getHost: async () => f.host, directory: f.directory });
	const mode = (allowed: boolean) => transport.setCommunityEnabled(new Request("http://localhost/api/plugins", { method: "PUT", body: JSON.stringify({ enabled: allowed }) }));
	if (!startup) assert.equal((await (await mode(true)).json()).communityEnabled, true);
	await began;
	assert.equal((await (await transport.list()).json()).communityEnabled, true);
	assert.equal(await f.host.call("a-ready", "proof"), "ready");
	assert.equal((await (await mode(false)).json()).communityEnabled, false);
	assert.equal(f.host.communityEnabled(), false);
	assert.deepEqual(JSON.parse(fs.readFileSync(f.state, "utf8")).enabled, enabled);
	assert.throws(() => f.host.asset("a-ready", ["main.js"]), /disabled/);
	await assert.rejects(f.host.call("a-ready", "proof"), /disabled/);
	assert.equal(await f.host.call("official", "proof"), "core");
	assert.ok(f.host.asset("official", ["main.js"]).bytes.length);
	await f.host.setEnabled("official", false); // Can drain the host queue before the plugin cooperates.
	assert.ok(f.history.includes("paused cleanup"));
	assert.equal(f.history.includes("unexpected later activation"), false);
	releasePending(); await new Promise<void>(resolve => setImmediate(resolve));
	await f.host.refresh();
	assert.ok(f.history.includes("late registration refused"));
	assert.ok(f.history.includes("late cleanup"));
	assert.equal(f.history.includes("unexpected later activation"), false);
});

test("browse, install, update and restart do not execute a downloaded build before explicit Enable; data survives", async t => {
	const f = fixture(t);
	// A removed local package can leave an old enable bit for this ID.
	fs.writeFileSync(f.state, JSON.stringify({ version: 1, communityEnabled: true, enabled: { [id]: true } }));
	assert.equal((await f.browse()).body.offers[0].action, "Install"); assert.deepEqual(f.fetched, [COMMUNITY_FEED_URL]);
	assert.equal((await f.install()).status, 200);
	assert.deepEqual(f.history, []); assert.equal(f.host.list().find(p => p.id === id)?.repository, repo);
	assert.throws(() => f.host.asset(id, ["main.js"]), /disabled/);
	await f.restart(); assert.deepEqual(f.history, []);
	await f.host.setEnabled(id, true); assert.equal(await f.host.call(id, "proof"), "1.0.0");
	const data = path.join(f.directory, id, "data", "fixture.txt"); fs.writeFileSync(data, "preserved");
	f.setBuild(build("1.1.0", `${id}/dist/`, [[`${id}/README.md`, "ignore outside dist"]]), "1.1.0");
	assert.equal((await f.browse()).body.offers[0].action, null);
	await f.host.setEnabled(id, false);
	assert.equal((await f.browse()).body.offers[0].action, "Update");
	const result = await f.install("Update"); assert.equal(result.status, 200); assert.deepEqual(await result.json(), { restartRequired: true });
	assert.equal(fs.readFileSync(data, "utf8"), "preserved");
	assert.equal(f.host.list().find(p => p.id === id)?.enabled, false);
	await assert.rejects(f.host.setEnabled(id, true), /Restart required/);
	await f.restart(); assert.deepEqual(f.history, ["activate", "cleanup"]);
	// A delisting cannot revoke a local build.
	f.delist(); assert.equal((await f.browse()).body.offers.length, 0);
	assert.equal((await f.install("Update")).status, 409);
	await f.host.setEnabled(id, true);
	// The test restarts the host but not Node's CJS module cache; a real process restart clears it.
	assert.equal(f.host.list().find(p => p.id === id)?.manifest?.version, "1.1.0");
});

test("uninstall removes only an unchanged disabled catalog build; retained data survives refresh, restart and reinstall", async t => {
	const f = fixture(t); await f.host.setCommunityEnabled(true);
	assert.equal((await f.install()).status, 200);
	const root = path.join(f.directory, id), dist = path.join(root, "dist"), data = path.join(root, "data", "kept.txt");
	fs.mkdirSync(path.dirname(data)); fs.writeFileSync(data, "preserved");
	fs.writeFileSync(path.join(root, "other.txt"), "also preserved");
	assert.equal((await f.browse()).body.offers[0].uninstallable, true);
	assert.equal((await f.uninstall("0".repeat(64))).status, 409);
	assert.equal((await f.uninstall(undefined, "different/repository")).status, 409);
	const requests = f.fetched.length;
	assert.equal((await f.uninstall()).status, 200);
	assert.equal(f.fetched.length, requests, "uninstall is a local operation");
	assert.equal(fs.existsSync(dist), false);
	assert.equal(fs.readFileSync(data, "utf8"), "preserved");
	assert.equal(fs.readFileSync(path.join(root, "other.txt"), "utf8"), "also preserved");
	await f.host.refresh(); assert.equal(f.host.list().some(p => p.id === id), false);
	const offer = (await f.browse()).body.offers[0];
	assert.equal(offer.action, "Install"); assert.equal(offer.uninstallable, false);
	assert.equal(f.host.catalogAction({ ...offer.listing, repository: "different/repository" }, offer.release), null, "retained data is not implicitly associated with another source");
	// No admitted code: a same-process reinstall remains an ordinary disabled install.
	assert.deepEqual(await (await f.install()).json(), { restartRequired: false });
	assert.equal(f.host.list().find(p => p.id === id)?.enabled, false);
	await f.host.setEnabled(id, true);
	assert.equal((await f.uninstall()).status, 409);
	await f.host.setEnabled(id, false);
	assert.equal((await f.uninstall()).status, 200);
	assert.deepEqual(await (await f.install()).json(), { restartRequired: true });
	await assert.rejects(f.host.setEnabled(id, true), /Restart required/);
	await f.restart(); assert.equal(f.host.list().find(p => p.id === id)?.enabled, false);
	assert.equal(fs.readFileSync(data, "utf8"), "preserved");
	f.delist(); assert.equal((await f.uninstall()).status, 200, "delisting does not prevent local removal");
	await f.restart(); assert.equal(f.host.list().some(p => p.id === id), false);
	assert.equal(fs.readFileSync(data, "utf8"), "preserved");
});

test("catalog uninstall refuses an unowned manually installed build", async t => {
	const f = fixture(t); await f.host.setCommunityEnabled(true);
	const dist = path.join(f.directory, id, "dist"); fs.mkdirSync(dist, { recursive: true });
	for (const [file, contents] of readCommunityPluginZip(build(), id)) fs.writeFileSync(path.join(dist, file), contents);
	await f.host.refresh();
	assert.equal((await f.browse()).body.offers[0].uninstallable, false);
	assert.equal((await f.uninstall()).status, 409);
	assert.equal(fs.readFileSync(path.join(dist, "manifest.json"), "utf8"), manifest("1.0.0"));
});

test("bad feed selection, partial data, unexpected redirects and invalid packages leave no new files; locally edited builds are not overwritten", async t => {
	const f = fixture(t); await f.host.setCommunityEnabled(true);
	assert.equal((await f.install("Install", "0".repeat(64))).status, 409);
	assert.deepEqual(f.fetched, [COMMUNITY_FEED_URL]);
	f.setResponse(new Response("partial"));
	const badChecksum = await f.install();
	assert.equal(badChecksum.status, 409);
	assert.deepEqual(await badChecksum.json(), { error: "The release ZIP does not match the catalog checksum. No plugin files changed." });
	f.setResponse(new Response(null, { status: 302, headers: { location: "https://example.invalid/artifact" } })); assert.equal((await f.install()).status, 503);
	f.setResponse(); f.setBuild(build("1.0.0", "", [], manifest("2.0.0")));
	const badVersion = await f.install();
	assert.equal(badVersion.status, 409);
	assert.deepEqual(await badVersion.json(), { error: "Cannot install this package: Manifest does not match the catalog release. No plugin files changed." });
	f.setBuild(build("1.0.0", "", [], manifest("1.0.0", { main: "missing.js" })));
	const missingEntry = await f.install();
	assert.equal(missingEntry.status, 409);
	assert.deepEqual(await missingEntry.json(), { error: "Cannot install this package: Missing or empty build file: missing.js. No plugin files changed." });
	assert.equal(fs.existsSync(path.join(f.directory, id)), false);
	f.setBuild(build()); assert.equal((await f.install()).status, 200);
	f.setBuild(build("1.1.0"), "1.1.0");
	const local = path.join(f.directory, id, "dist", "local.txt"); fs.writeFileSync(local, "local change");
	assert.equal((await f.browse()).body.offers[0].action, null);
	assert.equal((await f.browse()).body.offers[0].uninstallable, false);
	assert.equal((await f.uninstall()).status, 409);
	const requests = f.fetched.length;
	assert.equal((await f.install("Update")).status, 409);
	assert.deepEqual(f.fetched.slice(requests), [COMMUNITY_FEED_URL]);
	assert.equal(fs.readFileSync(local, "utf8"), "local change"); assert.deepEqual(f.history, []);
	fs.rmSync(local);
	assert.equal((await f.browse()).body.offers[0].action, "Update");
	const update = build("1.1.0");
	f.setResponse(new Response(new ReadableStream({ pull(controller) {
		fs.writeFileSync(local, "edited during download");
		controller.enqueue(Uint8Array.from(update)); controller.close();
	} }, { highWaterMark: 0 })));
	assert.equal((await f.install("Update")).status, 409);
	assert.equal(fs.readFileSync(local, "utf8"), "edited during download");
});

test("ZIP reader admits documented builds but rejects invalid paths, conflicting members and non-regular entries", () => {
	assert.deepEqual([...readCommunityPluginZip(build(), id).keys()], ["manifest.json", "main.js", "backend.cjs"]);
	assert.deepEqual([...readCommunityPluginZip(build("1.0.0", `${id}/dist/`, [[`${id}/dist/docs/a.txt`, "excluded"], [`${id}/dist/assets/a.txt`, "included"]]), id).keys()], ["manifest.json", "main.js", "backend.cjs", "assets/a.txt"]);
	for (const entry of [["../file", "bad"], ["dir\\file", "bad"], ["Main.js", "bad"], ["assets/a.txt", "bad", 0xa1ff], ["data/secret", "bad"], ["manifest.json", "bad"], ["assets/CON.txt", "bad"]] as [string, string, number?][]) {
		assert.throws(() => readCommunityPluginZip(build("1.0.0", "", [entry]), id), /Invalid plugin ZIP/);
	}
	const bytes = build(); assert.throws(() => readCommunityPluginZip(bytes.subarray(0, -1), id), /missing directory/);
});

test("generated website verifier shares package acceptance, metadata, errors and exact install files", async t => {
	const site = fs.mkdtempSync(path.join(tmpdir(), "lh-catalog-sync-"));
	t.after(() => fs.rmSync(site, { recursive: true, force: true }));
	fs.writeFileSync(path.join(site, "wrangler.jsonc"), JSON.stringify({ name: "learnharness-web" }));
	fs.writeFileSync(path.join(site, "package.json"), JSON.stringify({ type: "module" }));
	const candidate = { ...release(build()), icon: "book-open" };
	const listing = { id, repository: repo, name: "Fixture", author: "Example", description: "Fixture", downloadCount: 0, releases: [candidate] };
	const publicFeed = JSON.stringify({ schemaVersion: 1, plugins: [listing] });
	fs.writeFileSync(path.join(site, "community-plugins.json"), publicFeed);
	const runSync = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", fileURLToPath(new URL("../scripts/sync-community-catalog.ts", import.meta.url)), ...args, site], { encoding: "utf8" });
	const sync = (...args: string[]) => {
		const result = runSync(...args);
		assert.equal(result.status, 0, result.stderr || result.stdout);
	};
	sync(); sync("--check");
	for (const name of ["plugins/catalog/package-verifier.js", "plugins/catalog/plugin-icon.js", "plugins/catalog-contract.js"]) {
		const artifact = path.join(site, name);
		const original = fs.readFileSync(artifact, "utf8");
		const drifted = `${original}\n// Local drift\n`;
		const assertDrift = () => {
			const result = runSync("--check");
			assert.notEqual(result.status, 0);
			assert.ok(result.stderr.includes(`Website catalog artifact is out of sync: ${name}`));
		};
		fs.writeFileSync(artifact, drifted);
		assertDrift();
		assert.equal(fs.readFileSync(artifact, "utf8"), drifted, "check never repairs an artifact");
		fs.rmSync(artifact);
		assertDrift();
		assert.equal(fs.existsSync(artifact), false, "check never creates a missing artifact");
		sync(); sync("--check");
		assert.equal(fs.readFileSync(artifact, "utf8"), original);
	}
	assert.equal(fs.readFileSync(path.join(site, "community-plugins.json"), "utf8"), publicFeed);
	const { parseWebsiteCommunityFeed }: { parseWebsiteCommunityFeed: (value: unknown) => ReturnType<typeof parseCommunityFeed> } = await import(pathToFileURL(path.join(site, "plugins/catalog-contract.js")).href);
	assert.deepEqual(parseWebsiteCommunityFeed(JSON.parse(publicFeed)).plugins, [listing]);
	const malformedFeed = { schemaVersion: 1, plugins: [{ ...listing, downloadCount: "unknown", releases: [{ ...candidate, icon: "book-open\n" }] }] };
	assert.deepEqual(parseWebsiteCommunityFeed(malformedFeed), parseCommunityFeed(malformedFeed, coreIds));
	for (const coreId of coreIds) {
		const reserved = { schemaVersion: 1, plugins: [{ ...listing, id: coreId }] };
		assert.equal(parseCommunityFeed(reserved, []).plugins[0]?.id, coreId, "the listing is otherwise valid");
		assert.throws(() => parseWebsiteCommunityFeed(reserved), /Invalid community catalog listing/, `${coreId} is reserved in the generated website contract`);
	}
	const generated: { verifyCommunityPluginPackage: typeof verifyCommunityPluginPackage } = await import(pathToFileURL(path.join(site, "plugins/catalog/package-verifier.js")).href);
	const valid = (prefix = "", fields = {}) => zip([[`${prefix}manifest.json`, manifest("1.0.0", { backend: undefined, ...fields })], [`${prefix}main.js`, "// inert fixture"], [`${prefix}assets/example.txt`, "asset"], [`${prefix}docs/example.txt`, "documentation"]]);
	const root = valid(), wrapped = valid(`${id}/dist/`);
	const outcomes = [verifyCommunityPluginPackage, generated.verifyCommunityPluginPackage];
	for (const verify of outcomes) {
		for (const bytes of [root, wrapped]) {
			const candidate = verify(bytes, { expectedVersion: "1.0.0" });
			assert.equal(candidate.manifest.id, id);
			assert.equal(candidate.sha256, release(bytes).sha256);
			assert.deepEqual(candidate.files, readCommunityPluginZip(bytes, id));
			assert.deepEqual([...candidate.files.keys()], ["manifest.json", "main.js", "assets/example.txt"]);
			assert.deepEqual(verify(bytes, { expectedId: id, expectedVersion: "1.0.0", expectedApiVersion: 1, expectedMinAppVersion: "0.7.0", expectedSha256: candidate.sha256, appVersion: "0.7.0" }), candidate);
		}
		assert.equal(verify(valid("", { icon: "unknown-next-pack-icon" }), {}).manifest.icon, "unknown-next-pack-icon");
		assert.equal(verify(valid("", { icon: "book-open\n" }), {}).manifest.icon, undefined);
		const future = valid("", { minAppVersion: "2.0.0" });
		assert.equal(verify(future, {}).manifest.minAppVersion, "2.0.0");
		assert.throws(() => verify(future, { appVersion: "0.7.0" }), /Requires LearnHarness 2.0.0/);
		assert.throws(() => verify(valid("", { apiVersion: 2 }), {}), /Unsupported plugin apiVersion/);
		assert.throws(() => verify(valid("", { main: "missing.js" }), {}), /Missing or empty build file: missing.js/);
		assert.throws(() => verify(valid("other-plugin/dist/"), {}), /Plugin id must match/);
		assert.throws(() => verify(root, { expectedVersion: "2.0.0" }), /Manifest does not match the catalog release/);
		assert.throws(() => verify(root, { expectedSha256: "0".repeat(64) }), /does not match the catalog checksum/);
		assert.throws(() => verify(zip([["manifest.json", "not JSON"]]), {}), SyntaxError);
		const ambiguous = zip([["manifest.json", manifest("1.0.0", { backend: undefined })], ["main.js", "// inert fixture"], ["other-plugin/dist/manifest.json", manifest("1.0.0", { id: "other-plugin" })]]);
		assert.throws(() => verify(ambiguous, {}), /expected one built manifest/);
		assert.equal(verify(ambiguous, { expectedId: id }).manifest.id, id, "known-ID mode preserves existing install layout selection");
	}
});

test("staged publication rolls back the old build if state commit fails", t => {
	const f = fixture(t), dir = path.join(f.directory, id);
	fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
	fs.writeFileSync(path.join(dir, "dist", "old.txt"), "old");
	assert.throws(() => publishCatalogFiles(f.directory, id, new Map([["new.txt", Buffer.from("new")]]), () => { throw new Error("state failure"); }), /state failure/);
	assert.deepEqual(fs.readdirSync(path.join(dir, "dist")), ["old.txt"]);
	assert.deepEqual(fs.readdirSync(f.directory), [id]);
	assert.throws(() => removeCatalogFiles(f.directory, id, "0".repeat(64)), /installed build changed/);
	assert.deepEqual(fs.readdirSync(path.join(dir, "dist")), ["old.txt"], "failed removal restores the build");
});

async function readyToStage(t: TestContext, enabled = false) {
	const f = fixture(t);
	await f.host.setCommunityEnabled(true);
	assert.equal((await f.install()).status, 200);
	if (enabled) await f.host.setEnabled(id, true);
	const dist = path.join(f.directory, id, "dist"), data = path.join(f.directory, id, "data", "keep.txt");
	fs.mkdirSync(path.dirname(data), { recursive: true }); fs.writeFileSync(data, "keep this");
	const bytes = build("2.0.0"), pin = release(bytes, "2.0.0");
	f.setBuild(bytes, pin.version);
	return { ...f, get host() { return f.host; }, dist, data, bytes, pin, version: () => f.host.list().find(plugin => plugin.id === id)?.manifest?.version };
}
function holdResponse() {
	let enter!: (signal: AbortSignal) => void, finish!: () => void;
	const began = new Promise<AbortSignal>(resolve => { enter = resolve; });
	const released = new Promise<void>(resolve => { finish = resolve; });
	return { began, finish, handle: async (response: Response, signal: AbortSignal) => { enter(signal); await released; return response; } };
}

function catalogSettings(f: { host: ReturnType<typeof createPluginHost> }, pluginId = id) {
	const settings = f.host.catalogUpdateSettings(pluginId);
	assert.equal(settings.source, "catalog");
	return settings;
}

function expectedFailureReceipt(f: Awaited<ReturnType<typeof readyToStage>>, pin = f.pin) {
	const { revision, tree } = JSON.parse(fs.readFileSync(f.state, "utf8")).catalog[id];
	return { repository: repo, version: pin.version, sha256: pin.sha256, installedRevision: revision, installedTree: tree };
}

function assertFailureReceipt(f: Awaited<ReturnType<typeof readyToStage>>, pin = f.pin) {
	assert.deepEqual(JSON.parse(fs.readFileSync(f.failed, "utf8")), expectedFailureReceipt(f, pin));
	assert.equal(catalogSettings(f).suppressedVersion, pin.version);
}

async function optInAfterBoot(f: Awaited<ReturnType<typeof readyToStage>>) {
	await f.clock.advance(); // The empty permitted boot pass uses no network, but starts the cadence.
	assert.equal((await f.setAutomatic(true)).status, 200);
}

for (const enabled of [true, false]) test(`Update now stages ${enabled ? "enabled" : "disabled"} plugins and applies the exact ZIP before cold activation`, async t => {
	const f = await readyToStage(t, enabled);
	const saved = fs.readFileSync(f.state), oldBuild = fs.readFileSync(path.join(f.dist, "backend.cjs"));
	const liveSettings = await (await f.updateSettings()).json();
	assert.equal(liveSettings.source, "catalog"); assert.equal(liveSettings.version, "1.0.0"); assert.equal(liveSettings.repository, repo);
	assert.deepEqual(liveSettings.offer, { version: f.pin.version, sha256: f.pin.sha256 });
	assert.equal((await f.stage()).status, 200);
	assert.deepEqual(fs.readFileSync(path.join(f.dist, "backend.cjs")), oldBuild);
	assert.deepEqual(fs.readFileSync(f.state), saved, "staging changes only its own host artifact");
	assert.deepEqual((await (await f.updateSettings()).json()).pending, { version: f.pin.version, sha256: f.pin.sha256 });
	if (enabled) assert.equal(await f.host.call(id, "proof"), "1.0.0");
	else assert.deepEqual(f.history, []);
	await f.host.refresh(); assert.equal(f.version(), "1.0.0");

	f.setBuild(build("3.0.0"), "3.0.0"); f.setFeed(repo, [f.pin]);
	const requests = f.fetched.length;
	// Emulate the native loader's fresh Node process as well as a fresh host.
	const backendPath = fs.realpathSync(path.join(f.dist, "backend.cjs"));
	delete createRequire(import.meta.url).cache[backendPath];
	await f.restart();
	assert.deepEqual(f.fetched.slice(requests), [COMMUNITY_FEED_URL], "no ZIP download at startup");
	assert.equal(f.version(), "2.0.0");
	assert.equal(f.host.list().find(plugin => plugin.id === id)?.enabled, enabled);
	if (enabled) assert.equal(await f.host.call(id, "proof"), "2.0.0", "first backend activation uses the newly published package");
	else assert.deepEqual(f.history, [], "a disabled update does not execute at boot");
	assert.equal(JSON.parse(fs.readFileSync(f.state, "utf8")).enabled[id], enabled);
	assert.equal(fs.existsSync(f.pending), false); assert.equal(fs.readFileSync(f.data, "utf8"), "keep this");
	assert.equal((await (await f.updateSettings()).json()).offer.version, "3.0.0");
});

test("Update now uses host attestation and rejects local edits, manual/core builds, and same-version repins", async t => {
	const f = await readyToStage(t);
	const manual = path.join(f.directory, "manual", "dist");
	fs.mkdirSync(manual, { recursive: true });
	fs.writeFileSync(path.join(manual, "manifest.json"), manifest("1.0.0", { id: "manual", main: undefined }));
	fs.writeFileSync(path.join(manual, "backend.cjs"), backend("manual"));
	await f.host.refresh();
	const requests = f.fetched.length;
	assert.deepEqual(await (await f.updateSettings("official")).json(), { source: "core", version: null });
	assert.deepEqual(await (await f.updateSettings("manual")).json(), { source: "manual", version: "1.0.0" });
	assert.equal((await f.stage(undefined, "official")).status, 409);
	assert.equal((await f.stage(undefined, "manual")).status, 409);
	assert.equal((await f.setAutomatic(true, "official")).status, 409);
	assert.equal((await f.setAutomatic(true, "manual")).status, 409);
	assert.equal((await f.stage(undefined, "../fixture-plugin")).status, 400);
	const local = path.join(f.dist, "extra-tree"); fs.mkdirSync(local);
	assert.deepEqual(await (await f.updateSettings()).json(), { source: "modified", version: "1.0.0" });
	assert.equal((await f.stage()).status, 409);
	assert.equal((await f.setAutomatic(true)).status, 409);
	assert.equal(f.fetched.length, requests, "unattested packages never reach the catalog");
	fs.rmdirSync(local);
	f.setBuild(build("1.0.0", "", [["assets/different.txt", "repin"]]), "1.0.0");
	assert.equal((await (await f.updateSettings()).json()).catalog, "up-to-date");
	assert.equal((await f.stage()).status, 409);
	f.setBuild(build("0.9.0"), "0.9.0"); assert.equal((await f.stage()).status, 409);
	f.setFeed("elsewhere/plugin");
	assert.equal((await (await f.updateSettings()).json()).catalog, "no-compatible-release");
	assert.equal((await f.stage()).status, 409);
	assert.deepEqual(f.fetched.slice(requests), Array(5).fill(COMMUNITY_FEED_URL));
	assert.equal(fs.existsSync(f.pending), false);
});

test("one stage is reserved across windows; failed replacement keeps the previous verified ZIP", async t => {
	const f = await readyToStage(t), asset = holdResponse();
	f.network.asset = asset.handle;
	const first = f.stage(); await asset.began;
	const count = f.fetched.length;
	assert.equal((await f.stage()).status, 409);
	assert.equal((await (await f.updateSettings()).json()).staging, true);
	assert.equal(f.fetched.length, count);
	asset.finish(); assert.equal((await first).status, 200);
	f.network.asset = undefined;
	const prior = fs.readFileSync(f.pending);
	const v3 = build("3.0.0"); f.setBuild(v3, "3.0.0");
	const start = f.fetched.length;
	assert.equal((await f.stage(f.pin.sha256)).status, 409, "stale pin never silently selects a different release");
	assert.deepEqual(f.fetched.slice(start), [COMMUNITY_FEED_URL]);
	f.setResponse(new Response("bad checksum"));
	assert.match((await (await f.stage()).json()).error, /checksum/);
	assert.deepEqual(fs.readFileSync(f.pending), prior);
	f.setResponse(); f.setBuild(build("3.0.0", "", [["assets/unverified.txt", "unsafe archive member", 0xa1ff]]), "3.0.0");
	assert.equal((await f.stage()).status, 409, "even a matching SHA needs a valid archive structure");
	assert.deepEqual(fs.readFileSync(f.pending), prior);
	assert.equal((await (await f.updateSettings()).json()).pending.sha256, f.pin.sha256);
	f.setBuild(v3, "3.0.0"); assert.equal((await f.stage()).status, 200);
	assert.notDeepEqual(fs.readFileSync(f.pending), prior);
	assert.deepEqual(fs.readdirSync(path.dirname(f.pending)), [path.basename(f.pending)]);
	await f.restart(); assert.equal(f.version(), "3.0.0");
});

for (const sameDigest of [true, false]) test(`failed manual replacement with ${sameDigest ? "the same pin" : "a different pin for the same version"} keeps the original Ready build`, async t => {
	const f = await readyToStage(t);
	assert.equal((await f.stage()).status, 200);
	const ready = fs.readFileSync(f.pending);
	const repin = build(f.pin.version, "", [["assets/replacement.txt", "not the Ready build"]]);
	if (!sameDigest) f.setBuild(repin, f.pin.version);
	f.setResponse(new Response("bad checksum"));
	const response = await f.stage();
	assert.equal(response.status, 409);
	assert.match((await response.json()).error, /checksum/);
	assert.deepEqual(fs.readFileSync(f.pending), ready);
	assert.equal(catalogSettings(f).pending?.sha256, f.pin.sha256);
	if (sameDigest) {
		assert.equal(fs.existsSync(f.failed), false, "same-pin download failure must not look like a failed apply of the verified ZIP");
		assert.equal(catalogSettings(f).suppressedVersion, undefined);
	} else assertFailureReceipt(f, release(repin, f.pin.version));

	f.setResponse(); f.setBuild(f.bytes, f.pin.version);
	const start = f.fetched.length;
	await f.restart();
	assert.deepEqual(f.fetched.slice(start), [COMMUNITY_FEED_URL], "revalidate and use the original ZIP without another download");
	assert.equal(f.version(), f.pin.version);
	assert.equal(fs.existsSync(path.join(f.dist, "assets/replacement.txt")), false);
	assert.equal(fs.existsSync(f.pending), false);
	assert.equal(fs.existsSync(f.failed), false);
});

test("a terminal receipt published before a crash suppresses replay of the exact pending ZIP", async t => {
	const f = await readyToStage(t);
	assert.equal((await f.stage()).status, 200);
	// Model a crash after the terminal receipt was renamed into place but before the ZIP was unlinked.
	const receipt = JSON.stringify(expectedFailureReceipt(f));
	fs.writeFileSync(f.failed, receipt);
	const start = f.fetched.length;
	await f.restart(); await f.clock.advance();
	assert.deepEqual(f.fetched.slice(start), [], "an exact terminal match is settled locally, even though the original pin is still listed");
	assert.equal(f.version(), "1.0.0");
	assert.equal(fs.existsSync(f.pending), false);
	assert.equal(catalogSettings(f).pending, undefined);
	assert.equal(fs.readFileSync(f.failed, "utf8"), receipt);
	assertFailureReceipt(f);
});

for (const denied of ["withdrawn", "changed SHA", "different repository", "incompatible"]) test(`startup discards a pending exact pin when catalog says no: ${denied}`, async t => {
	const f = await readyToStage(t); assert.equal((await f.stage()).status, 200);
	if (denied === "withdrawn") f.delist();
	else if (denied === "changed SHA") f.setBuild(build("2.0.0", "", [["assets/repin.txt", "not the approved build"]]), "2.0.0");
	else if (denied === "different repository") f.setFeed("other/plugin");
	else { f.setBuild(build("3.0.0"), "3.0.0"); f.setFeed(repo, [{ ...f.pin, minAppVersion: "900.0.0" }]); }
	const requests = f.fetched.length;
	await f.restart();
	assert.deepEqual(f.fetched.slice(requests), [COMMUNITY_FEED_URL]);
	assert.equal(f.version(), "1.0.0"); assert.equal(fs.existsSync(f.pending), false);
	assert.match((await (await f.updateSettings()).json()).failure, /no longer offers this exact compatible release/);
	assertFailureReceipt(f);
	f.setFeed(); f.setBuild(f.bytes, f.pin.version);
	const restored = f.fetched.length;
	await f.restart(); assert.equal(f.version(), "1.0.0"); assert.equal(f.fetched.length, restored, "no retry after an explicit negative answer");
	assert.equal((await f.stage()).status, 200); await f.restart(); assert.equal(f.version(), "2.0.0");
});

for (const unavailable of ["offline", "unreadable feed"]) test(`${unavailable} keeps a verified ZIP pending without an attempted apply, retry or re-download`, async t => {
	const f = await readyToStage(t); assert.equal((await f.stage()).status, 200);
	const saved = fs.readFileSync(f.pending), state = fs.readFileSync(f.state);
	f.network.feed = async () => {
		if (unavailable === "offline") throw new Error("offline fixture");
		return Response.json({ schemaVersion: "unreadable" });
	};
	const reads = f.fetched.length;
	await f.restart(); await f.host.refresh();
	assert.deepEqual(f.fetched.slice(reads), [COMMUNITY_FEED_URL], "only one check at a cold start");
	assert.deepEqual(fs.readFileSync(f.pending), saved); assert.deepEqual(fs.readFileSync(f.state), state); assert.equal(f.version(), "1.0.0");
	const waiting = await (await f.updateSettings()).json();
	assert.match(waiting.pending.waiting, /catalog was unavailable at startup/); assert.equal(waiting.failure, undefined);
	f.network.feed = undefined;
	const later = f.fetched.length;
	await f.restart(); assert.deepEqual(f.fetched.slice(later), [COMMUNITY_FEED_URL]);
	assert.equal(f.version(), "2.0.0");
});

for (const failure of ["checksum", "state commit", "old tree race"]) test(`startup ${failure} failure keeps or restores the previous build and consumes the pending update`, async t => {
	const f = await readyToStage(t); assert.equal((await f.stage()).status, 200);
	const state = fs.readFileSync(f.state), previous = fs.readFileSync(path.join(f.dist, "backend.cjs"));
	if (failure === "checksum") {
		const envelope = fs.readFileSync(f.pending); envelope[envelope.length - 1]! ^= 0x80; fs.writeFileSync(f.pending, envelope);
	}
	const rename = fsDefault.renameSync;
	fsDefault.renameSync = (source, destination) => {
		if (failure === "state commit" && destination === f.state) throw new Error("fixture state commit failed");
		if (failure === "old tree race" && source === f.dist) fs.writeFileSync(path.join(f.dist, "last-second.txt"), "local");
		return rename(source, destination);
	};
	syncBuiltinESMExports();
	try { await f.restart(); } finally { fsDefault.renameSync = rename; syncBuiltinESMExports(); }
	assert.deepEqual(fs.readFileSync(f.state), state);
	assert.deepEqual(fs.readFileSync(path.join(f.dist, "backend.cjs")), previous);
	assert.equal(fs.readFileSync(f.data, "utf8"), "keep this"); assert.equal(fs.existsSync(f.pending), false);
	assert.equal(f.version(), "1.0.0");
	if (failure === "old tree race") {
		assert.equal(fs.readFileSync(path.join(f.dist, "last-second.txt"), "utf8"), "local");
		assert.equal(fs.existsSync(f.failed), false, "an unbound failure cannot suppress future automatic offers");
	} else {
		assert.match((await (await f.updateSettings()).json()).failure, /Could not finish.*(checksum|fixture state commit failed)/);
		assertFailureReceipt(f);
	}
	const subsequent = f.fetched.length;
	await f.restart(); assert.equal(f.version(), "1.0.0"); assert.equal(f.fetched.length, subsequent);
});

test("Restricted cold start makes no attempt, and Off→On cancels an already held startup decision", async t => {
	const f = await readyToStage(t, true); assert.equal((await f.stage()).status, 200);
	const saved = fs.readFileSync(f.pending);
	await f.host.setCommunityEnabled(false);
	const reads = f.fetched.length;
	await f.restart(); assert.equal(f.fetched.length, reads);
	assert.equal((await f.updateSettings()).status, 409); assert.equal((await f.stage()).status, 409);
	assert.equal(f.fetched.length, reads);
	await f.host.setCommunityEnabled(true); assert.equal(f.version(), "1.0.0");
	assert.deepEqual(fs.readFileSync(f.pending), saved);
	const feed = holdResponse(); f.network.feed = feed.handle;
	await f.restart(true);
	const signal = await feed.began;
	assert.equal((await (await f.updateSettings()).json()).checking, true);
	await f.host.setCommunityEnabled(false); assert.equal(signal.aborted, true);
	await f.host.setCommunityEnabled(true); assert.equal(await f.host.call(id, "proof"), "1.0.0");
	feed.finish(); await f.host.initialize();
	assert.deepEqual(fs.readFileSync(f.pending), saved);
	assert.equal(f.version(), "1.0.0");
	f.network.feed = undefined; await f.restart(); assert.equal(f.version(), "2.0.0");
});

test("Off aborts an in-flight download and prevents publication even if that download ignores abort", async t => {
	const f = await readyToStage(t), asset = holdResponse();
	f.network.asset = asset.handle;
	const pending = f.stage(), signal = await asset.began;
	await f.host.setCommunityEnabled(false); assert.equal(signal.aborted, true);
	await f.host.setCommunityEnabled(true);
	asset.finish(); assert.equal((await pending).status, 409);
	assert.equal(fs.existsSync(f.pending), false); assert.equal(f.version(), "1.0.0");
});

test("a held startup checks only the captured artifact; Enable and Refresh cannot bypass its activation hold", async t => {
	const f = await readyToStage(t), feed = holdResponse();
	const dist = path.join(f.directory, "unrelated", "dist"); fs.mkdirSync(dist, { recursive: true });
	fs.writeFileSync(path.join(dist, "manifest.json"), manifest("1.0.0", { id: "unrelated", main: undefined }));
	fs.writeFileSync(path.join(dist, "backend.cjs"), backend("unrelated"));
	await f.host.refresh(); await f.host.setEnabled("unrelated", true);
	assert.equal((await f.stage()).status, 200);
	f.network.feed = feed.handle;
	await f.restart(true); await feed.began; f.network.feed = undefined;
	await f.host.setEnabled(id, true); await f.host.refresh();
	await assert.rejects(f.host.call(id, "proof"), /disabled or unavailable/);
	assert.throws(() => f.host.asset(id, ["main.js"]), /disabled or unavailable/);
	assert.equal(await f.host.call("unrelated", "proof"), "unrelated");
	const original = fs.lstatSync(f.pending).ino;
	assert.equal((await f.stage()).status, 200, "even restaging exactly the same bytes creates a new intent");
	assert.notEqual(fs.lstatSync(f.pending).ino, original);
	feed.finish(); await f.host.initialize();
	assert.equal(await f.host.call(id, "proof"), "1.0.0");
	assert.equal(fs.existsSync(f.pending), true, "the replacement must survive this cold-start decision");
	await f.restart(); assert.equal(f.version(), "2.0.0");
});

for (const intervening of ["edit", "Browse update", "uninstall and reinstall"]) test(`a slow staging request cannot publish after ${intervening}`, async t => {
	const f = await readyToStage(t), asset = holdResponse();
	f.network.asset = asset.handle;
	const staged = f.stage(); await asset.began; f.network.asset = undefined;
	if (intervening === "edit") fs.writeFileSync(path.join(f.dist, "edited.txt"), "local");
	else if (intervening === "Browse update") assert.equal((await f.install("Update")).status, 200);
	else {
		assert.equal((await f.uninstall()).status, 200);
		f.setBuild(build()); assert.equal((await f.install()).status, 200);
	}
	asset.finish(); assert.equal((await staged).status, 409);
	assert.equal(fs.existsSync(f.pending), false); assert.equal(fs.readFileSync(f.data, "utf8"), "keep this");
});

test("uninstall clears a pending update without touching data or using the feed", async t => {
	const f = await readyToStage(t); assert.equal((await f.stage()).status, 200);
	const requests = f.fetched.length;
	assert.equal((await f.uninstall()).status, 200);
	assert.equal(fs.existsSync(f.pending), false); assert.equal(fs.existsSync(f.dist), false);
	await f.restart(); assert.equal(f.fetched.length, requests); assert.equal(fs.readFileSync(f.data, "utf8"), "keep this");
});

function interruptedPublication(f: Awaited<ReturnType<typeof readyToStage>>, boundary: string, via = "settings") {
	const boot = String.raw`
		import fs from 'node:fs';
		import path from 'node:path';
		import { syncBuiltinESMExports } from 'node:module';
		import { createPluginHost } from './src/server/plugin-host.ts';
		import { verifyCommunityPluginPackage } from './src/server/community-plugin-package.ts';
		const [directory, dist, state, rawPin, rawZip, boundary, via] = process.argv.slice(1);
		const id = 'fixture-plugin', pin = JSON.parse(rawPin);
		const listing = { id, repository: 'example/fixture-plugin', releases: [pin] };
		const original = fs.renameSync;
		let swapped = false;
		fs.renameSync = (from, to) => {
			if (boundary === 'pre-commit' && swapped && to === state) process.exit(77);
			original(from, to);
			if (from === dist && path.basename(to) === 'old-dist' && boundary === 'old-dist') process.exit(77);
			if (to === dist) { swapped = true; if (boundary === 'new-dist') process.exit(77); }
			if (boundary === 'post-commit' && swapped && to === state) process.exit(77);
		};
		syncBuiltinESMExports();
		const host = createPluginHost({ directory, appVersion: '0.7.0',
			readCommunityCatalog: async () => {
				if (via === 'browse') throw new Error('offline startup keeps any unrelated stage pending before the Browse request');
				return { plugins: [listing] };
			},
		});
		await host.initialize();
		if (via === 'browse') {
			const { files } = verifyCommunityPluginPackage(Buffer.from(rawZip, 'base64'), { expectedId: id, expectedSha256: pin.sha256 });
			await host.installFromCatalog(listing, pin, 'Update', files, new AbortController().signal);
		}
	`;
	const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", boot, f.directory, f.dist, f.state, JSON.stringify(f.pin), f.bytes.toString("base64"), boundary, via], { encoding: "utf8", timeout: 15_000 });
	assert.equal(child.status, 77, `${child.error ?? ""}\n${child.stdout}${child.stderr}`);
}

async function readyToInstall(t: TestContext, mode: "Install" | "Reinstall") {
	const f = fixture(t);
	const root = path.join(f.directory, id), dist = path.join(root, "dist");
	const data = path.join(root, "data", "keep.txt"), sibling = path.join(root, "source.txt");
	if (mode === "Reinstall") {
		await f.host.setCommunityEnabled(true);
		assert.equal((await f.install()).status, 200);
		fs.mkdirSync(path.dirname(data)); fs.writeFileSync(data, "retained data"); fs.writeFileSync(sibling, "retained sibling");
		assert.equal((await f.uninstall()).status, 200);
	} else {
		// An orphaned old enable choice must not enable the incoming build.
		fs.writeFileSync(f.state, JSON.stringify({ version: 1, communityEnabled: true, enabled: { [id]: true, "other-plugin": true } }));
	}
	const bytes = build("2.0.0", "", [["assets/proof.txt", "verified asset"]]), pin = release(bytes, "2.0.0");
	f.setBuild(bytes, pin.version);
	return { ...f, get host() { return f.host; }, root, dist, data, sibling, bytes, pin, prior: fs.readFileSync(f.state),
		checkRetained() {
			if (mode === "Reinstall") {
				assert.equal(fs.readFileSync(data, "utf8"), "retained data");
				assert.equal(fs.readFileSync(sibling, "utf8"), "retained sibling");
			}
		},
	};
}

function interruptedInstall(f: Pick<Awaited<ReturnType<typeof readyToInstall>>, "directory" | "state" | "root" | "pin" | "bytes">, boundary: string) {
	const boot = String.raw`
		import fs from 'node:fs';
		import path from 'node:path';
		import { syncBuiltinESMExports } from 'node:module';
		import { createPluginHost } from './src/server/plugin-host.ts';
		import { verifyCommunityPluginPackage } from './src/server/community-plugin-package.ts';
		const [directory, root, state, rawPin, rawZip, boundary] = process.argv.slice(1);
		const id = 'fixture-plugin', pin = JSON.parse(rawPin);
		const target = fs.existsSync(root) ? path.join(root, 'dist') : root;
		const previous = JSON.parse(fs.readFileSync(state, 'utf8')).catalog?.[id]?.tree;
		const rename = fs.renameSync;
		fs.renameSync = (from, to) => {
			// The old host could write an enable bit without attestation.
			// Interrupt the provenance write, not that extra write.
			const commit = to === state && JSON.parse(fs.readFileSync(from, 'utf8')).catalog?.[id]?.tree !== previous;
			if ((commit && boundary === 'before-state') || (to === target && boundary === 'before-publish')) process.exit(77);
			rename(from, to);
			if ((commit && boundary === 'after-state') || (to === target && boundary === 'after-publish')) process.exit(77);
		};
		syncBuiltinESMExports();
		const host = createPluginHost({ directory, appVersion: '0.7.0' });
		await host.initialize();
		const { files } = verifyCommunityPluginPackage(Buffer.from(rawZip, 'base64'), { expectedId: id, expectedVersion: pin.version, expectedSha256: pin.sha256, appVersion: '0.7.0' });
		await host.installFromCatalog({ id, repository: 'example/fixture-plugin', releases: [pin] }, pin, 'Install', files, new AbortController().signal);
	`;
	const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", boot, f.directory, f.root, f.state, JSON.stringify(f.pin), f.bytes.toString("base64"), boundary], { encoding: "utf8", timeout: 15_000 });
	assert.equal(child.status, 77, `${child.error ?? ""}\n${child.stdout}${child.stderr}`);
}

for (const mode of ["Install", "Reinstall"] as const) for (const boundary of ["before-state", "after-state", "before-publish", "after-publish"]) test(`no-live Browse ${mode}: real exit at ${boundary}`, async t => {
	const f = await readyToInstall(t, mode);
	await f.host.dispose();
	interruptedInstall(f, boundary);
	const interrupted = fs.readFileSync(f.state), published = boundary === "after-publish";
	const requests = f.fetched.length;
	await f.restart();
	assert.equal(f.fetched.length, requests, "startup never tries to fetch or retry Install");
	assert.deepEqual(f.history, [], "no backend runs before explicit enable");
	assert.equal(f.host.catalogRecoveryIssue(id), undefined, "a no-live Install has no interrupted Update to settle");
	assert.deepEqual(fs.readFileSync(f.state), interrupted, "startup does not repair or adopt a build by changing state");
	f.checkRetained();
	if (!published) {
		assert.equal(fs.existsSync(f.dist), false, "the publish rename is the only point that exposes the build");
		assert.equal(fs.existsSync(f.root), mode === "Reinstall");
		assert.equal(f.host.list().some(plugin => plugin.id === id), false);
		const offer = (await f.browse()).body.offers[0];
		assert.equal(offer.action, "Install"); assert.equal(offer.uninstallable, false);
		if (mode === "Reinstall") assert.equal(f.host.catalogAction({ ...offer.listing, repository: "elsewhere/fixture-plugin" }, offer.release), null);
		assert.equal((await f.install()).status, 200, "retry from Browse can publish the same release");
	}
	if (boundary === "before-state") assert.deepEqual(interrupted, f.prior, "the previous state survives until the atomic state rename");
	else assert.deepEqual(JSON.parse(interrupted.toString()), JSON.parse(fs.readFileSync(f.state, "utf8")), "retry does not change the already saved disabled attestation");
	const plugin = f.host.list().find(plugin => plugin.id === id);
	const state = JSON.parse(fs.readFileSync(f.state, "utf8"));
	assert.equal(state.enabled[id], false);
	assert.equal(state.enabled["other-plugin"], mode === "Install" ? true : undefined);
	assert.equal(plugin?.status, "disabled"); assert.equal(plugin?.repository, repo);
	assert.equal(state.catalog[id].revision, plugin.revision, "staged and live snapshots have the same revision");
	assert.equal(fs.readFileSync(path.join(f.dist, "assets", "proof.txt"), "utf8"), "verified asset");
	const next = build("3.0.0"); f.setBuild(next, "3.0.0");
	await f.restart();
	assert.equal((await f.browse()).body.offers[0].action, "Update");
	const settings = await (await f.updateSettings()).json();
	assert.equal(settings.source, "catalog"); assert.equal(settings.offer.version, "3.0.0");
	assert.equal((await f.stage()).status, 200, "Update now is not fenced");
	const backendPath = fs.realpathSync(path.join(f.dist, "backend.cjs"));
	delete createRequire(import.meta.url).cache[backendPath];
	await f.host.setEnabled(id, true); assert.equal(await f.host.call(id, "proof"), "2.0.0");
	f.checkRetained();
});

for (const mode of ["Install", "Reinstall"] as const) test(`no-live Browse ${mode}: a published tree modified before restart is not adopted`, async t => {
	const f = await readyToInstall(t, mode);
	await f.host.dispose(); interruptedInstall(f, "after-publish");
	// Change the full tree without changing the executable snapshot revision.
	const local = path.join(f.dist, "empty-local-folder"); fs.mkdirSync(local);
	const state = fs.readFileSync(f.state), requests = f.fetched.length;
	await f.restart();
	assert.equal(f.host.catalogUpdateSettings(id).source, "modified");
	assert.deepEqual(f.fetched.slice(requests), []); assert.deepEqual(f.history, []);
	assert.deepEqual(fs.readFileSync(f.state), state);
	assert.equal(fs.lstatSync(local).isDirectory(), true);
	assert.equal((await f.browse()).body.offers[0].action, null);
	assert.equal((await f.install()).status, 409);
	assert.equal((await f.stage()).status, 409);
	f.checkRetained();
});

for (const mode of ["Install", "Reinstall"] as const) for (const failure of ["state write", "publish"]) test(`no-live Browse ${mode}: failed ${failure} leaves prior state intact`, async t => {
	const f = await readyToInstall(t, mode), rename = fsDefault.renameSync;
	const target = mode === "Install" ? f.root : f.dist;
	const previousTree = JSON.parse(f.prior.toString()).catalog?.[id]?.tree;
	fsDefault.renameSync = (from, to) => {
		if ((failure === "publish" && to === target) || (failure === "state write" && to === f.state && JSON.parse(fs.readFileSync(from, "utf8")).catalog?.[id]?.tree !== previousTree)) {
			throw new Error(`fixture ${failure} failure`);
		}
		rename(from, to);
	};
	syncBuiltinESMExports();
	try {
		const response = await f.install(); assert.equal(response.status, 500);
		assert.match((await response.json()).error, new RegExp(`fixture ${failure} failure`));
	} finally { fsDefault.renameSync = rename; syncBuiltinESMExports(); }
	assert.deepEqual(fs.readFileSync(f.state), f.prior);
	assert.equal(fs.existsSync(f.dist), false);
	assert.equal((await f.browse()).body.offers[0].action, "Install");
	f.checkRetained();
});

for (const race of ["new root", "replaced retained root", "dist in retained root"] as const) test(`no-live Browse Install preserves ${race} appearing during staging`, async t => {
	const f = await readyToInstall(t, race === "new root" ? "Install" : "Reinstall"), write = fsDefault.writeFileSync;
	// Simulate a manual change while the already-verified ZIP is being staged.
	const parked = path.join(f.directory, ".parked-retained-root");
	const target = race === "dist in retained root" ? f.dist : f.root;
	let ino: number | undefined;
	fsDefault.writeFileSync = (filename, ...args) => {
		write(filename, ...args);
		if (ino !== undefined || typeof filename !== "string" || !filename.startsWith(path.join(f.directory, ".catalog-stage-"))) return;
		if (race === "replaced retained root") fs.renameSync(f.root, parked);
		fs.mkdirSync(target);
		ino = fs.lstatSync(target).ino;
	};
	syncBuiltinESMExports();
	try { assert.equal((await f.install()).status, 500); }
	finally { fsDefault.writeFileSync = write; syncBuiltinESMExports(); }
	assert.notEqual(ino, undefined, "the manual change happened inside staging");
	assert.equal(fs.lstatSync(target).ino, ino, "do not replace even an empty directory");
	assert.deepEqual(fs.readdirSync(target), []);
	assert.deepEqual(fs.readFileSync(f.state), f.prior);
	if (race === "replaced retained root") {
		assert.equal(fs.readFileSync(path.join(parked, "data", "keep.txt"), "utf8"), "retained data");
		assert.equal(fs.readFileSync(path.join(parked, "source.txt"), "utf8"), "retained sibling");
	} else f.checkRetained();
});

test("no-live Browse Reinstall rechecks dist after the attestation is written", async t => {
	const f = await readyToInstall(t, "Reinstall"), rename = fsDefault.renameSync;
	let ino: number | undefined;
	fsDefault.renameSync = (from, to) => {
		rename(from, to);
		if (to !== f.state || ino !== undefined) return;
		// The retained root remains the same, but someone puts a dist there
		// after the state commit. Do not let rename replace even an empty dist.
		fs.mkdirSync(f.dist);
		ino = fs.lstatSync(f.dist).ino;
	};
	syncBuiltinESMExports();
	try { assert.equal((await f.install()).status, 500); }
	finally { fsDefault.renameSync = rename; syncBuiltinESMExports(); }
	assert.notEqual(ino, undefined, "the state commit must happen before any dist appears");
	assert.equal(fs.lstatSync(f.dist).ino, ino);
	assert.deepEqual(fs.readdirSync(f.dist), []);
	assert.deepEqual(fs.readFileSync(f.state), f.prior);
	f.checkRetained();
});

test("no-live Browse Reinstall still treats an older uninstall orphan as not installed", async t => {
	const f = await readyToInstall(t, "Reinstall");
	const bytes = build(), stage = fs.mkdtempSync(path.join(f.directory, ".catalog-stage-")), backup = path.join(stage, "old-dist");
	fs.mkdirSync(backup);
	for (const [file, contents] of readCommunityPluginZip(bytes, id)) fs.writeFileSync(path.join(backup, file), contents);
	const requests = f.fetched.length;
	await f.restart();
	assert.equal(f.fetched.length, requests);
	assert.equal(f.host.list().some(plugin => plugin.id === id), false);
	assert.equal(f.host.catalogRecoveryIssue(id), undefined);
	assert.deepEqual(fs.readFileSync(f.state), f.prior);
	assert.equal((await f.browse()).body.offers[0].action, "Install");
	assert.equal(fs.readFileSync(path.join(backup, "backend.cjs"), "utf8"), backend("1.0.0"));
	f.checkRetained();
});

test("no-live Browse recovery still fences an interrupted Update with no live dist and missing old-dist", async t => {
	const f = await readyToStage(t), state = fs.readFileSync(f.state);
	await f.host.dispose(); interruptedPublication(f, "old-dist", "browse");
	const stage = interruptedStage(f);
	fs.rmSync(path.join(stage, "old-dist"), { recursive: true });
	await f.restart();
	assert.match(f.host.catalogRecoveryIssue(id) ?? "", /No attested catalog backup/);
	assert.equal(fs.existsSync(f.dist), false);
	assert.deepEqual(fs.readFileSync(f.state), state);
	assert.equal(fs.readFileSync(path.join(stage, id, "dist", "backend.cjs"), "utf8"), backend("2.0.0"));
	assert.equal((await f.install()).status, 409);
});

for (const boundary of ["old-dist", "new-dist", "pre-commit", "post-commit"]) test(`cold recovery at ${boundary} settles the exact pending update before discovery or activation`, async t => {
	const f = await readyToStage(t, true);
	assert.equal((await f.stage()).status, 200);
	const pending = fs.readFileSync(f.pending), oldState = fs.readFileSync(f.state);
	await f.host.dispose();
	const backendPath = fs.realpathSync(path.join(f.dist, "backend.cjs"));
	delete createRequire(import.meta.url).cache[backendPath];
	interruptedPublication(f, boundary);
	assert.deepEqual(fs.readFileSync(f.pending), pending, "pending survives until publication and state commit can be settled");
	const committed = boundary !== "old-dist", version = committed ? "2.0.0" : "1.0.0";
	if (boundary !== "post-commit") assert.deepEqual(fs.readFileSync(f.state), oldState, "the process exited before saving attestation");
	let swept = false;
	f.hooks.recover = () => {
		swept = true;
		const raw = fs.readFileSync(path.join(f.dist, "manifest.json"), "utf8");
		assert.equal(JSON.parse(raw).version, version, "task recovery must see the coherent dist");
		return recoverPluginTaskRecords(f.directory);
	};
	const started = f.fetched.length;
	await f.restart();
	assert.deepEqual(f.fetched.slice(started), [], "never pull the feed for a settled swap");
	assert.equal(f.version(), version); // The reviewer’s original first-rename red probe.
	assert.equal(swept, true);
	assert.equal(await f.host.call(id, "proof"), version);
	assert.equal(fs.readFileSync(f.data, "utf8"), "keep this");
	assert.equal(JSON.parse(fs.readFileSync(f.state, "utf8")).enabled[id], true);
	if (!committed) assert.deepEqual(fs.readFileSync(f.state), oldState);
	assert.equal(fs.existsSync(f.pending), false);
	const settings = f.host.catalogUpdateSettings(id);
	assert.equal(settings.source, "catalog");
	if (committed) assert.equal(settings.failure, undefined, "state-proven commit is silent");
	else {
		assert.match(settings.failure ?? "", /interrupted.*previous build was restored/i);
		assertFailureReceipt(f);
	}
	assert.deepEqual(fs.readdirSync(path.dirname(f.pending)), committed ? [] : [path.basename(f.failed)]);
	assert.equal(fs.readdirSync(f.directory).some(name => name.startsWith(".catalog-stage-")), false);
	await f.restart(); assert.equal(f.version(), version); assert.equal(f.fetched.length, started);
});

function interruptedStage(f: Awaited<ReturnType<typeof readyToStage>>) {
	const [retained] = fs.readdirSync(f.directory).filter(name => name.startsWith(".catalog-stage-") && fs.existsSync(path.join(f.directory, name, "old-dist")));
	assert(retained);
	return path.join(f.directory, retained);
}

for (const boundary of ["old-dist", "new-dist", "pre-commit", "post-commit"]) test(`disabled Browse Update locally recovers at ${boundary}`, async t => {
	const f = await readyToStage(t), state = fs.readFileSync(f.state);
	await f.host.dispose();
	interruptedPublication(f, boundary, "browse");
	const retained = interruptedStage(f), witness = path.join(retained, id, "dist", "backend.cjs");
	assert.equal(fs.readFileSync(witness, "utf8"), backend("2.0.0"), "Browse must leave the exact candidate as an independent witness");
	const started = f.fetched.length, committed = boundary !== "old-dist";
	await f.restart();
	assert.equal(f.version(), committed ? "2.0.0" : "1.0.0");
	if (!committed) assert.deepEqual(fs.readFileSync(f.state), state);
	assert.deepEqual(f.fetched.slice(started), []);
	assert.equal(f.host.list().find(plugin => plugin.id === id)?.status, "disabled");
	assert.equal(fs.readFileSync(f.data, "utf8"), "keep this");
	assert.deepEqual(f.history, []);
	assert.equal(f.host.catalogUpdateSettings(id).source, "catalog");
	assert.equal(f.host.catalogUpdateSettings(id).failure, undefined);
	if (committed) assert.equal(fs.existsSync(retained), false);
	else assert.equal(fs.existsSync(retained), false, "the proved rollback stage is retired");
});

function interruptRollbackSettlement(f: Awaited<ReturnType<typeof readyToStage>>, stage: string, boundary: "pending removed" | "partial cleanup") {
	const boot = String.raw`
		import fs from 'node:fs';
		import path from 'node:path';
		import { syncBuiltinESMExports } from 'node:module';
		import { createPluginHost } from './src/server/plugin-host.ts';
		const [directory, stage, pending, boundary] = process.argv.slice(1);
		const unlink = fs.unlinkSync, rename = fs.renameSync, rm = fs.rmSync;
		let parked = stage;
		fs.unlinkSync = file => {
			unlink(file);
			if (boundary === 'pending removed' && file === pending) process.exit(77);
		};
		fs.renameSync = (from, to) => { rename(from, to); if (from === stage) parked = to; };
		fs.rmSync = (target, options) => {
			const backup = path.join(parked, 'old-dist');
			if (boundary === 'partial cleanup' && (target === backup || target === parked || (parked !== stage && target === path.dirname(parked)))) {
				// Simulate a process exit mid-recursion after old-dist is deleted
				// but the candidate still exists.
				rm(backup, { recursive: true });
				process.exit(77);
			}
			rm(target, options);
		};
		syncBuiltinESMExports();
		await createPluginHost({ directory, appVersion: '0.7.0' }).initialize();
	`;
	const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", boot, f.directory, stage, f.pending, boundary], { encoding: "utf8", timeout: 15_000 });
	assert.equal(child.status, 77, `${child.error ?? ""}\n${child.stdout}${child.stderr}`);
}

for (const scenario of ["Browse", "Browse then interrupted Reinstall", "Browse with partial cleanup", "Settings", "Settings after pending disposal", "Settings with partial cleanup"] as const) test(`rollback retirement: ${scenario} does not fence Uninstall and Reinstall`, async t => {
	const f = await readyToStage(t), via = scenario.startsWith("Settings") ? "settings" : "browse";
	if (via === "settings") assert.equal((await f.stage()).status, 200);
	const before = fs.readFileSync(f.state), root = path.dirname(f.dist), sibling = path.join(root, "source.txt");
	fs.writeFileSync(sibling, "keep source");
	await f.host.dispose(); interruptedPublication(f, "old-dist", via);
	const stage = interruptedStage(f);
	assert.equal(fs.readFileSync(path.join(stage, id, "dist", "backend.cjs"), "utf8"), backend("2.0.0"));
	if (scenario.includes("pending disposal")) {
		interruptRollbackSettlement(f, stage, "pending removed");
		assert.equal(fs.existsSync(f.pending), false, "the process exited after consuming the exact pin");
		assert.equal(fs.existsSync(stage), true, "retirement had not yet run");
	} else if (scenario.includes("partial cleanup")) interruptRollbackSettlement(f, stage, "partial cleanup");
	const requests = f.fetched.length;
	await f.restart();
	assert.equal(f.version(), "1.0.0");
	assert.deepEqual(fs.readFileSync(f.state), before);
	assert.equal(f.host.catalogUpdateSettings(id).source, "catalog");
	assert.equal(f.host.catalogRecoveryIssue(id), undefined);
	assert.equal(fs.existsSync(f.pending), false);
	assert.equal(f.fetched.length, requests);
	assert.equal((await f.uninstall()).status, 200);
	assert.equal(fs.existsSync(f.dist), false);
	if (scenario.includes("interrupted Reinstall")) {
		await f.host.dispose(); interruptedInstall({ ...f, root }, "before-publish");
		assert.equal(fs.existsSync(f.dist), false);
		assert.notDeepEqual(fs.readFileSync(f.state), before, "Reinstall attested before the exit");
	}
	const saved = fs.readFileSync(f.state);
	await f.restart();
	assert.equal(f.fetched.length, requests);
	assert.equal(f.host.catalogRecoveryIssue(id), undefined, "a completed rollback must not fence a later Reinstall");
	assert.equal(f.version(), undefined);
	assert.deepEqual(fs.readFileSync(f.state), saved);
	assert.equal((await f.browse()).body.offers[0].action, "Install");
	assert.equal((await f.install()).status, 200);
	assert.equal(f.version(), "2.0.0");
	assert.equal(f.host.catalogUpdateSettings(id).source, "catalog");
	assert.equal(fs.existsSync(stage), false, "the identified stage no longer exists at its recovery path");
	assert.equal(fs.readFileSync(f.data, "utf8"), "keep this");
	assert.equal(fs.readFileSync(sibling, "utf8"), "keep source");
	assert.deepEqual(f.history, []);
});

for (const change of ["edited candidate", "replaced stage", "extra sibling"] as const) test(`rollback retirement: do not remove a stage with ${change}`, async t => {
	const f = await readyToStage(t);
	await f.host.dispose(); interruptedPublication(f, "old-dist", "browse");
	const stage = interruptedStage(f), witness = path.join(stage, id, "dist", "backend.cjs");
	f.hooks.recover = () => {
		// Task recovery runs after the old build has been restored but before
		// discovery and settlement. Model a manual change in that interval.
		if (change === "edited candidate") fs.writeFileSync(witness, backend("edited stage"));
		else if (change === "replaced stage") {
			const parked = path.join(f.directory, ".catalog-stage-fixture-parked");
			fs.renameSync(stage, parked); fs.cpSync(parked, stage, { recursive: true });
		} else fs.writeFileSync(path.join(stage, "manual.txt"), "not transaction evidence");
		return {};
	};
	await f.restart();
	assert.equal(f.version(), "1.0.0");
	assert.equal(fs.readFileSync(witness, "utf8"), backend(change === "edited candidate" ? "edited stage" : "2.0.0"));
	assert.equal(fs.readFileSync(path.join(stage, "old-dist", "backend.cjs"), "utf8"), backend("1.0.0"));
	if (change === "extra sibling") assert.equal(fs.readFileSync(path.join(stage, "manual.txt"), "utf8"), "not transaction evidence");
	assert.equal(fs.readFileSync(f.data, "utf8"), "keep this");
	assert.match(f.host.catalogRecoveryIssue(id) ?? "", /evidence changed/);
	assert.equal((await f.uninstall()).status, 409);
});

test("rollback retirement: preserve the stage and pending ZIP when their bytes do not match", async t => {
	const f = await readyToStage(t);
	assert.equal((await f.stage()).status, 200);
	const pending = fs.readFileSync(f.pending), state = fs.readFileSync(f.state);
	const bytes = build("2.0.0", "", [["build-choice.txt", "Browse"]]), pin = release(bytes, "2.0.0");
	await f.host.dispose(); interruptedPublication({ ...f, bytes, pin }, "old-dist", "browse");
	const stage = interruptedStage(f), started = f.fetched.length;
	await f.restart();
	assert.equal(f.version(), "1.0.0");
	assert.equal(f.fetched.length, started);
	assert.deepEqual(fs.readFileSync(f.state), state);
	assert.deepEqual(fs.readFileSync(f.pending), pending);
	assert.equal(fs.readFileSync(path.join(stage, id, "dist", "build-choice.txt"), "utf8"), "Browse");
	assert.equal(fs.readFileSync(path.join(stage, "old-dist", "backend.cjs"), "utf8"), backend("1.0.0"));
	assert.match(f.host.catalogRecoveryIssue(id) ?? "", /pending ZIP could not be matched/);
	assert.equal((await f.uninstall()).status, 409);
});

test("a committed interrupted Browse re-pin does not fence the build behind an unrelated Settings pin", async t => {
	const f = await readyToStage(t);
	assert.equal((await f.stage()).status, 200);
	const bytes = build("2.0.0", "", [["build-choice.txt", "Browse"]]), pin = release(bytes, "2.0.0");
	f.setBuild(bytes, pin.version);
	await f.host.dispose(); interruptedPublication({ ...f, bytes, pin }, "new-dist", "browse");
	assert.equal(fs.existsSync(f.pending), true, "the unrelated staged pin survives into recovery");
	const started = f.fetched.length, stage = interruptedStage(f);
	for (let boot = 0; boot < 2; boot++) {
		await f.restart();
		assert.equal(f.version(), "2.0.0");
		assert.equal(fs.readFileSync(path.join(f.dist, "build-choice.txt"), "utf8"), "Browse");
		assert.equal(f.fetched.length, started);
		assert.equal(f.host.catalogRecoveryIssue(id), undefined, "the matching Browse witness proves the local commit; the earlier Settings pin is stale");
		const settings = f.host.catalogUpdateSettings(id);
		assert.equal(settings.source, "catalog");
		assert.doesNotMatch(settings.failure ?? "", /interrupted|settle|attention/);
		assert.equal(settings.suppressedVersion, undefined);
		assert.equal(fs.existsSync(f.failed), false, "a proved Browse commit is not a terminal failure");
		assert.equal(fs.existsSync(f.pending), false);
		assert.equal(fs.existsSync(stage), false);
	}
});

for (const leaveRestricted of [false, true]) test(`Restricted restores only the old build and retains retry evidence until ${leaveRestricted ? "leaving Restricted" : "a permitted cold start"}`, async t => {
	const f = await readyToStage(t);
	assert.equal((await f.stage()).status, 200);
	const pending = fs.readFileSync(f.pending);
	await f.host.dispose(); interruptedPublication(f, "new-dist");
	const state = JSON.parse(fs.readFileSync(f.state, "utf8"));
	fs.writeFileSync(f.state, JSON.stringify({ ...state, communityEnabled: false }));
	const started = f.fetched.length;
	await f.restart();
	assert.equal(f.version(), "1.0.0");
	assert.equal(f.host.communityEnabled(), false);
	assert.deepEqual(fs.readFileSync(f.pending), pending);
	assert.equal(f.fetched.length, started);
	const [retained] = fs.readdirSync(f.directory).filter(name => name.startsWith(".catalog-stage-"));
	assert(retained);
	assert.equal(fs.readFileSync(path.join(f.directory, retained, "old-dist", "backend.cjs"), "utf8"), backend("1.0.0"));
	if (leaveRestricted) await f.host.setCommunityEnabled(true);
	else { fs.writeFileSync(f.state, JSON.stringify(state)); await f.restart(); }
	assert.equal(f.version(), "1.0.0"); assert.equal(fs.existsSync(f.pending), false);
	assert.match(f.host.catalogUpdateSettings(id).failure ?? "", /interrupted/);
	assert.equal(f.fetched.length, started);
	assert.equal((await f.stage(f.pin.sha256)).status, 200, "a fresh manual request may choose the same exact SHA");
	await f.restart(); assert.equal(f.version(), "2.0.0");
	assert.equal(fs.existsSync(f.pending), false);
});

for (const replaced of [false, true]) test(`stale pending after ${replaced ? "Browse replacement" : "local edit"} makes no catalog request or activation hold`, async t => {
	const f = await readyToStage(t, !replaced);
	assert.equal((await f.stage()).status, 200);
	const editedBackend = path.join(f.dist, "backend.cjs");
	if (replaced) {
		f.setBuild(build("3.0.0"), "3.0.0");
		assert.equal((await f.install("Update")).status, 200);
	} else {
		fs.writeFileSync(editedBackend, backend("locally edited"));
		delete createRequire(import.meta.url).cache[fs.realpathSync(editedBackend)];
	}
	assert.equal(fs.existsSync(f.pending), true);
	const started = f.fetched.length;
	const ineligibleFetch = holdResponse(); t.after(ineligibleFetch.finish);
	f.network.feed = ineligibleFetch.handle;
	await f.restart(true);
	assert.deepEqual(f.fetched.slice(started), [], "only currently attested installed community packages may reach the update catalog");
	await f.host.initialize();
	assert.equal(f.version(), replaced ? "3.0.0" : "1.0.0");
	if (!replaced) assert.equal(await f.host.call(id, "proof"), "locally edited");
	assert.equal(fs.existsSync(f.pending), false);
	assert.match(f.host.catalogUpdateSettings(id).failure ?? "", /installed catalog build changed/);
	assert.equal(fs.existsSync(f.failed), false, "stale pending is not a terminal failure");
	assert.equal(fs.readFileSync(f.data, "utf8"), "keep this");
});

test("an interrupted publication with two possible backups does not move either or activate an uncommitted build", async t => {
	const f = await readyToStage(t, true);
	assert.equal((await f.stage()).status, 200);
	const pending = fs.readFileSync(f.pending);
	await f.host.dispose(); interruptedPublication(f, "new-dist");
	const [retained] = fs.readdirSync(f.directory).filter(name => name.startsWith(".catalog-stage-"));
	assert(retained);
	const original = path.join(f.directory, retained), other = path.join(f.directory, ".catalog-stage-copy42");
	fs.cpSync(original, other, { recursive: true });
	const started = f.fetched.length, history = [...f.history];
	await f.restart();
	assert.match(f.host.list().find(plugin => plugin.id === id)?.error ?? "", /Multiple possible interrupted catalog publications/);
	assert.equal(fs.readFileSync(path.join(f.dist, "backend.cjs"), "utf8"), backend("2.0.0"));
	for (const stage of [original, other]) assert.equal(fs.readFileSync(path.join(stage, "old-dist", "backend.cjs"), "utf8"), backend("1.0.0"));
	assert.deepEqual(f.history, history); assert.equal(f.fetched.length, started);
	assert.deepEqual(fs.readFileSync(f.pending), pending);
});

test("a failed rollback does not activate the uncommitted build or consume evidence before recovery", async t => {
	const f = await readyToStage(t, true);
	assert.equal((await f.stage()).status, 200);
	const pending = fs.readFileSync(f.pending), rename = fsDefault.renameSync;
	let swapped = false;
	fsDefault.renameSync = (from, to) => {
		if (swapped && (to === f.state || from === f.dist)) throw new Error("fixture state/rollback write failure");
		rename(from, to);
		if (to === f.dist) swapped = true;
	};
	syncBuiltinESMExports();
	try { await f.restart(); }
	finally { fsDefault.renameSync = rename; syncBuiltinESMExports(); }
	assert.match(f.host.list().find(plugin => plugin.id === id)?.error ?? "", /Rollback failed/);
	await assert.rejects(f.host.call(id, "proof"));
	assert.deepEqual(fs.readFileSync(f.pending), pending);
	const started = f.fetched.length;
	await f.restart();
	assert.equal(f.version(), "2.0.0", "the next boot can prove and locally commit the published candidate");
	assert.equal(fs.existsSync(f.pending), false); assert.equal(f.fetched.length, started);
});

// Port of the independent reviewer probes. The Browse witness may occupy
// <id>/dist, so check the parked contents rather than only path presence.
for (const mode of ["ordinary", "Restricted"]) for (const via of ["settings", "browse"]) test(`review: ${mode} recovery does not move a modified live root after ${via} publication`, async t => {
	const f = await readyToStage(t), staged = via === "settings";
	if (staged) assert.equal((await f.stage()).status, 200);
	const pending = staged ? fs.readFileSync(f.pending) : undefined;
	await f.host.dispose(); interruptedPublication(f, "new-dist", via);
	if (mode === "Restricted") {
		const state = JSON.parse(fs.readFileSync(f.state, "utf8"));
		fs.writeFileSync(f.state, JSON.stringify({ ...state, communityEnabled: false }));
	}
	const state = fs.readFileSync(f.state), stage = interruptedStage(f);
	const edited = path.join(f.dist, "backend.cjs"), editedBytes = backend("locally edited after interruption");
	const witness = path.join(stage, id, "dist", "backend.cjs"), backup = path.join(stage, "old-dist", "backend.cjs");
	fs.writeFileSync(edited, editedBytes);
	const started = f.fetched.length;
	await f.restart();
	assert.deepEqual({
		liveContents: fs.readFileSync(edited, "utf8"),
		parkedEdit: fs.existsSync(witness) && fs.readFileSync(witness, "utf8") === editedBytes,
		feed: f.fetched.slice(started),
		pendingPreserved: !staged || (fs.existsSync(f.pending) && fs.readFileSync(f.pending).equals(pending!)),
		data: fs.readFileSync(f.data, "utf8"),
	}, { liveContents: editedBytes, parkedEdit: false, feed: [], pendingPreserved: true, data: "keep this" });
	assert.equal(fs.readFileSync(backup, "utf8"), backend("1.0.0"));
	if (!staged) assert.equal(fs.readFileSync(witness, "utf8"), backend("2.0.0"));
	assert.deepEqual(fs.readFileSync(f.state), state);
	const error = f.host.list().find(plugin => plugin.id === id)?.error;
	assert.match(error ?? "", /could not verify an interrupted catalog update.*Close all hosts/);
	if (mode === "Restricted") await f.host.setCommunityEnabled(true);
	const response = await f.updateSettings();
	const view = await response.json();
	assert.equal(view.source, "unverified"); assert.match(view.failure, /Close all hosts/);
	assert.equal((await f.stage()).status, 409);
	assert.equal((await f.install("Update")).status, 409);
	assert.equal(f.fetched.length, started);
	await assert.rejects(f.host.setEnabled(id, true));
	assert.deepEqual(f.history, []);
});

for (const missing of ["pending ZIP", "old attestation witness"]) test(`recovery fences an exact-looking live Settings build missing its ${missing}`, async t => {
	const f = await readyToStage(t, true);
	assert.equal((await f.stage()).status, 200);
	await f.host.dispose(); interruptedPublication(f, "new-dist");
	const stage = interruptedStage(f), pending = fs.readFileSync(f.pending), state = fs.readFileSync(f.state);
	if (missing === "pending ZIP") fs.unlinkSync(f.pending);
	else fs.rmSync(path.join(stage, "old-dist"), { recursive: true });
	const started = f.fetched.length, history = [...f.history];
	await f.restart();
	assert.equal(f.host.catalogUpdateSettings(id).source, "unverified");
	assert.deepEqual(f.fetched.slice(started), []); assert.deepEqual(f.history, history);
	assert.deepEqual(fs.readFileSync(f.state), state);
	assert.equal(fs.readFileSync(path.join(f.dist, "backend.cjs"), "utf8"), backend("2.0.0"));
	if (missing === "old attestation witness") assert.deepEqual(fs.readFileSync(f.pending), pending);
});

test("Restricted rolls back a positively identified live Browse candidate without fetching or committing", async t => {
	const f = await readyToStage(t);
	await f.host.dispose(); interruptedPublication(f, "new-dist", "browse");
	const stage = interruptedStage(f);
	assert.equal(fs.readFileSync(path.join(stage, id, "dist", "backend.cjs"), "utf8"), backend("2.0.0"));
	const state = JSON.parse(fs.readFileSync(f.state, "utf8")), started = f.fetched.length;
	state.communityEnabled = false; fs.writeFileSync(f.state, JSON.stringify(state));
	await f.restart();
	assert.equal(f.version(), "1.0.0"); assert.equal(f.fetched.length, started);
	assert.deepEqual(JSON.parse(fs.readFileSync(f.state, "utf8")), state);
	assert.equal(fs.readFileSync(path.join(stage, id, "dist", "backend.cjs"), "utf8"), backend("2.0.0"));
	await f.host.setCommunityEnabled(true);
	await f.restart(); assert.equal(f.version(), "1.0.0"); assert.equal(f.fetched.length, started);
});

test("pending storage does not read or write through symlinks or admit partial publications", async t => {
	const f = await readyToStage(t);
	const location = path.dirname(f.pending), target = path.join(path.dirname(location), "other-folder");
	fs.mkdirSync(target); fs.symlinkSync(target, location, "dir");
	assert.equal((await f.stage()).status, 500); assert.deepEqual(fs.readdirSync(target), []);
	fs.unlinkSync(location); fs.mkdirSync(location);
	fs.writeFileSync(`${f.pending}.tmp`, "partial");
	const requests = f.fetched.length; await f.restart(); assert.equal(f.fetched.length, requests);
	assert.equal(f.version(), "1.0.0");
	assert.equal((await f.stage()).status, 200);
	const storedElsewhere = path.join(target, "archive"); fs.renameSync(f.pending, storedElsewhere); fs.symlinkSync(storedElsewhere, f.pending);
	await f.restart();
	assert.equal(f.version(), "1.0.0"); assert.equal(fs.existsSync(f.pending), false);
	assert.ok(fs.statSync(storedElsewhere).size > 0);
	assert.match((await (await f.updateSettings()).json()).failure, /Unsafe pending update file/);
	assert.equal(fs.existsSync(f.failed), false, "an unreadable pending target cannot produce a receipt");
});

test("one automatic pass shares the feed, respects the daily cadence, and skips Ready plugins", async t => {
	const f = await readyToStage(t), otherId = "second-fixture";
	const installed = f.setAdditionalBuild(otherId, "1.0.0");
	assert.equal((await f.install("Install", installed.sha256, otherId)).status, 200);
	const otherPin = f.setAdditionalBuild(otherId, "2.0.0"), start = f.fetched.length;
	const asset = (repository: string, version: string) => `https://github.com/${repository}/releases/download/v${version}/fixture.zip`;
	await optInAfterBoot(f);
	await f.host.setAutomaticUpdates(otherId, true);
	assert.deepEqual(JSON.parse(fs.readFileSync(f.state, "utf8")).automaticUpdates, [
		{ id, repository: repo }, { id: otherId, repository: `example/${otherId}` },
	]);
	await f.clock.advance(DAY - 1);
	assert.deepEqual(f.fetched.slice(start), [], "opting in is not a new check");
	await f.clock.advance(1);
	assert.equal(f.fetched[start], COMMUNITY_FEED_URL);
	assert.deepEqual(f.fetched.slice(start + 1).sort(), [asset(repo, "2.0.0"), asset(`example/${otherId}`, "2.0.0")].sort());
	assert.equal(f.version(), "1.0.0", "automatic staging never hot-applies a build");
	assert.equal(catalogSettings(f).pending?.sha256, f.pin.sha256);
	assert.equal(catalogSettings(f, otherId).pending?.sha256, otherPin.sha256);
	assert.deepEqual(f.history, [], "checking and staging don't execute either disabled plugin");

	const pending = fs.readFileSync(f.pending), done = f.fetched.length;
	assert.equal((await f.setAutomatic(false)).status, 200);
	assert.equal(catalogSettings(f).automaticUpdates, false);
	assert.deepEqual(fs.readFileSync(f.pending), pending, "opting out cannot discard Ready");
	assert.equal((await f.setAutomatic(true)).status, 200);
	f.setBuild(build("3.0.0"), "3.0.0"); f.setAdditionalBuild(otherId, "3.0.0");
	await f.clock.advance(DAY - 1);
	assert.equal(f.fetched.length, done, "Off→On cannot force a poll within a day");
	await f.clock.advance(1);
	assert.deepEqual(f.fetched.slice(done), [], "already-Ready plugins don't need another feed or ZIP");
	assert.deepEqual(fs.readFileSync(f.pending), pending);
	assert.equal(catalogSettings(f, otherId).pending?.sha256, otherPin.sha256);
});

test("a persisted opt-in first checks only after leaving a Restricted cold start", async t => {
	const f = await readyToStage(t);
	await optInAfterBoot(f);
	await f.host.setCommunityEnabled(false);
	const start = f.fetched.length;
	await f.restart(); await f.clock.advance(DAY);
	assert.deepEqual(f.fetched.slice(start), []);
	assert.equal(fs.existsSync(f.pending), false);
	await f.host.setCommunityEnabled(true); await f.clock.advance();
	assert.equal(catalogSettings(f).automaticUpdates, true);
	assert.equal(catalogSettings(f).pending?.sha256, f.pin.sha256);
	assert.deepEqual(f.fetched.slice(start), [COMMUNITY_FEED_URL, `https://github.com/${repo}/releases/download/${f.pin.tag}/${f.pin.asset}`]);
});

test("an automatic opt-in is bound to the attested repository, not just the plugin ID", async t => {
	const f = await readyToStage(t);
	await optInAfterBoot(f);
	// Model the same ID with a different verified source while the old
	// preference is left in state. Only the pref's original repo is authorized.
	const state = JSON.parse(fs.readFileSync(f.state, "utf8"));
	state.catalog[id].repository = "elsewhere/fixture-plugin";
	fs.writeFileSync(f.state, JSON.stringify(state));
	f.setFeed(state.catalog[id].repository);
	const started = f.fetched.length;
	await f.restart(); await f.clock.advance();
	assert.equal(catalogSettings(f).automaticUpdates, false);
	assert.equal(fs.existsSync(f.pending), false);
	assert.equal(f.fetched.length, started);
});

test("off and re-opt-in while the shared automatic feed is held cannot admit the old candidate", async t => {
	const f = await readyToStage(t), feed = holdResponse();
	t.after(feed.finish);
	await optInAfterBoot(f);
	f.network.feed = feed.handle;
	const started = f.fetched.length;
	await f.clock.advance(DAY); await feed.began;
	assert.equal((await f.setAutomatic(false)).status, 200);
	assert.equal((await f.setAutomatic(true)).status, 200);
	feed.finish(); await f.clock.advance();
	assert.deepEqual(f.fetched.slice(started), [COMMUNITY_FEED_URL]);
	assert.equal(fs.existsSync(f.pending), false);
	assert.equal(fs.existsSync(f.failed), false);
});

test("automatic Off→On invalidates an unpublished download but does not cancel a manual one", async t => {
	const f = await readyToStage(t), asset = holdResponse();
	t.after(asset.finish);
	await optInAfterBoot(f);
	f.network.asset = asset.handle;
	await f.clock.advance(DAY);
	assert.equal(catalogSettings(f).staging, true);
	const signal = await asset.began, start = f.fetched.length;
	assert.equal((await f.setAutomatic(false)).status, 200);
	assert.equal(signal.aborted, true);
	assert.equal((await f.setAutomatic(true)).status, 200);
	asset.finish(); await f.clock.advance();
	assert.equal(fs.existsSync(f.pending), false, "a late response from the old opt-in cannot publish into the new one");
	assert.equal(fs.existsSync(f.failed), false, "cancellation is not a terminal failure");
	assert.equal(f.fetched.length, start, "re-enabling cannot start a second pass");

	const manual = holdResponse(); t.after(manual.finish);
	f.network.asset = manual.handle;
	const staged = f.stage();
	const manualSignal = await Promise.race([manual.began, staged.then(response => assert.fail(`manual request returned ${response.status} before downloading`))]);
	assert.equal((await f.setAutomatic(false)).status, 200);
	assert.equal(manualSignal.aborted, false, "the automatic preference is not a global update gate");
	manual.finish(); assert.equal((await staged).status, 200);
	assert.equal(catalogSettings(f).pending?.sha256, f.pin.sha256);
	assert.equal(f.version(), "1.0.0");
});

for (const failure of ["checksum", "structure"]) test(`automatic ${failure} failure suppresses the failed version across restart and a catalog re-pin`, async t => {
	const f = await readyToStage(t);
	const badZip = failure === "structure" ? build("3.0.0", "", [["unsafe-link", "not a file", 0xa1ff]]) : build("3.0.0");
	const pin = release(badZip, "3.0.0");
	f.setBuild(badZip, pin.version);
	if (failure === "checksum") f.setResponse(new Response("bad checksum"));
	await optInAfterBoot(f); await f.clock.advance(DAY);
	assertFailureReceipt(f, pin);
	assert.equal(fs.existsSync(f.pending), false);
	assert.equal(f.version(), "1.0.0");
	assert.equal(fs.readFileSync(f.data, "utf8"), "keep this");

	f.setResponse();
	const repin = build(pin.version, "", [["assets/re-pin.txt", "same version, different ZIP"]]);
	assert.notEqual(release(repin, pin.version).sha256, pin.sha256);
	f.setBuild(repin, pin.version);
	const started = f.fetched.length;
	await f.restart(); await f.clock.advance();
	assert.deepEqual(f.fetched.slice(started), [COMMUNITY_FEED_URL], "the new SHA doesn't authorize a retry of the suppressed version");
	assertFailureReceipt(f, pin);
	assert.equal(fs.existsSync(f.pending), false);
});

test("an older fallback stages but clears the newer failure only when applied, sharing the startup feed", async t => {
	const f = await readyToStage(t), otherId = "second-fixture";
	const installed = f.setAdditionalBuild(otherId, "1.0.0");
	assert.equal((await f.install("Install", installed.sha256, otherId)).status, 200);
	const bytes = build("3.0.0"), failed = release(bytes, "3.0.0");
	f.setBuild(bytes, failed.version); f.setResponse(new Response("bad checksum"));
	await optInAfterBoot(f); await f.clock.advance(DAY);
	assertFailureReceipt(f, failed);

	f.setBuild(f.bytes, f.pin.version); f.setFeed(repo, [failed]); f.setResponse();
	const fallbackStart = f.fetched.length;
	await f.clock.advance(DAY);
	assert.equal(catalogSettings(f).pending?.sha256, f.pin.sha256, "a lower compatible release remains eligible even when the failed release is still listed");
	assert.deepEqual(f.fetched.slice(fallbackStart), [COMMUNITY_FEED_URL, `https://github.com/${repo}/releases/download/${f.pin.tag}/${f.pin.asset}`]);
	assertFailureReceipt(f, failed);
	assert.equal(f.version(), "1.0.0");

	f.setFeed(); // After applying the fallback, keep the first plugin up to date for the boot-pass check.
	const otherPin = f.setAdditionalBuild(otherId, "2.0.0"), start = f.fetched.length;
	assert.equal((await f.setAutomatic(true, otherId)).status, 200);
	await f.restart(); await f.clock.advance();
	assert.deepEqual(f.fetched.slice(start), [COMMUNITY_FEED_URL, `https://github.com/example/${otherId}/releases/download/${otherPin.tag}/${otherPin.asset}`], "boot revalidation and the initial automatic pass reuse one feed; only the second plugin needs a download");
	assert.equal(f.version(), f.pin.version);
	assert.equal(catalogSettings(f, otherId).pending?.sha256, otherPin.sha256);
	assert.equal(fs.existsSync(f.pending), false);
	assert.equal(fs.existsSync(f.failed), false);
	assert.equal(catalogSettings(f).suppressedVersion, undefined);
});

test("offline and transient passes retain the bound failure, while successfully staging a newer release clears it", async t => {
	const f = await readyToStage(t);
	await optInAfterBoot(f);
	f.setResponse(new Response("checksum mismatch")); await f.clock.advance(DAY);
	assertFailureReceipt(f);
	const failed = fs.readFileSync(f.failed);
	const next = build("3.0.0"), pin = release(next, "3.0.0"); f.setBuild(next, pin.version); f.setResponse();
	let start = f.fetched.length;
	f.network.feed = async () => { throw new Error("offline fixture"); };
	await f.clock.advance(DAY);
	assert.deepEqual(f.fetched.slice(start), [COMMUNITY_FEED_URL]);
	assert.deepEqual(fs.readFileSync(f.failed), failed);
	assert.equal(fs.existsSync(f.pending), false);
	start = f.fetched.length;
	f.network.feed = undefined;
	f.network.asset = async () => { throw new Error("transient transport error"); };
	await f.clock.advance(DAY);
	assert.deepEqual(f.fetched.slice(start), [COMMUNITY_FEED_URL, `https://github.com/${repo}/releases/download/${pin.tag}/${pin.asset}`]);
	assert.deepEqual(fs.readFileSync(f.failed), failed);
	assert.equal(fs.existsSync(f.pending), false);
	f.network.asset = undefined;
	await f.clock.advance(DAY);
	assert.equal(catalogSettings(f).pending?.sha256, pin.sha256);
	assert.equal(fs.existsSync(f.failed), false);
	assert.equal(catalogSettings(f).suppressedVersion, undefined);
});

for (const reset of ["Update now", "Uninstall"]) test(`${reset} clears the durable automatic failure`, async t => {
	const f = await readyToStage(t);
	await optInAfterBoot(f);
	f.setResponse(new Response("checksum mismatch")); await f.clock.advance(DAY);
	assertFailureReceipt(f);
	if (reset === "Update now") {
		assert.equal((await f.stage("not-a-pin")).status, 400);
		assertFailureReceipt(f);
		const held = holdResponse(); t.after(held.finish);
		f.setResponse(); f.network.asset = held.handle;
		const staged = f.stage();
		await Promise.race([held.began, staged.then(response => assert.fail(`manual request returned ${response.status} before downloading`))]);
		assert.equal(fs.existsSync(f.failed), false, "explicit retry clears suppression before the transfer finishes");
		held.finish(); assert.equal((await staged).status, 200, "manual retry can stage the same version");
	} else {
		const started = f.fetched.length;
		assert.equal((await f.uninstall()).status, 200);
		assert.equal(f.fetched.length, started);
		assert.equal(JSON.parse(fs.readFileSync(f.state, "utf8")).automaticUpdates, undefined);
		assert.equal(fs.existsSync(f.failed), false);
		assert.equal(fs.readFileSync(f.data, "utf8"), "keep this");
	}
});

test("Browse Update and Uninstall immediately abort manual and automatic in-flight downloads and clear updatesInFlight (PH-4)", async t => {
	// Case 1: Manual stageCatalogUpdate aborted immediately by Browse Update.
	{
		const f = await readyToStage(t), asset = holdResponse();
		t.after(asset.finish);
		f.network.asset = asset.handle;
		const staged = f.stage();
		const downloadSignal = await asset.began;
		assert.equal(catalogSettings(f).staging, true);
		f.network.asset = undefined;
		assert.equal((await f.install("Update")).status, 200);
		assert.equal(downloadSignal.aborted, true, "Browse Update must abort orphaned manual download immediately");
		assert.equal(catalogSettings(f).staging, false, "updatesInFlight must clear immediately on Browse Update");
		asset.finish();
		assert.equal((await staged).status, 409);
		assert.equal(fs.existsSync(f.pending), false);
		assert.equal(catalogSettings(f).failure, undefined);
	}

	// Case 2: Manual stageCatalogUpdate aborted immediately by Uninstall, allowing immediate reinstall + fresh staging.
	{
		const f = await readyToStage(t), asset = holdResponse();
		t.after(asset.finish);
		f.network.asset = asset.handle;
		const staged = f.stage();
		const downloadSignal = await asset.began;
		assert.equal(catalogSettings(f).staging, true);
		f.network.asset = undefined;
		assert.equal((await f.uninstall()).status, 200);
		assert.equal(downloadSignal.aborted, true, "Uninstall must abort orphaned manual download immediately");
		const v1 = build("1.0.0"), v2 = build("2.0.0"), pin2 = release(v2, "2.0.0");
		f.setBuild(v1, "1.0.0");
		assert.equal((await f.install()).status, 200);
		assert.equal(catalogSettings(f).staging, false, "reinstalled plugin must not inherit stale updatesInFlight lock");
		f.setBuild(v2, "2.0.0");
		assert.equal((await f.stage(pin2.sha256)).status, 200, "fresh staging after uninstall+reinstall must not 409 on stale lock");
		asset.finish();
		assert.equal((await staged).status, 409);
		assert.equal(catalogSettings(f).pending?.sha256, pin2.sha256, "late orphaned download cannot disturb replacement stage");
	}

	// Case 3: Automatic download aborted immediately by Browse Update.
	{
		const f = await readyToStage(t), asset = holdResponse();
		t.after(asset.finish);
		await optInAfterBoot(f);
		f.network.asset = asset.handle;
		await f.clock.advance(DAY);
		const downloadSignal = await asset.began;
		assert.equal(catalogSettings(f).staging, true);
		f.network.asset = undefined;
		assert.equal((await f.install("Update")).status, 200);
		assert.equal(downloadSignal.aborted, true, "Browse Update must abort orphaned automatic download immediately");
		assert.equal(catalogSettings(f).staging, false, "updatesInFlight must clear immediately for automatic downloads too");
		asset.finish();
		await f.clock.advance();
		assert.equal(fs.existsSync(f.pending), false);
	}
});
