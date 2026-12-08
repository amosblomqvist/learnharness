import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fsDefault, * as fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { test, type TestContext } from "node:test";
import { crc32, deflateRawSync } from "node:zlib";
import { COMMUNITY_FEED_URL, COMMUNITY_README_LIMIT, communityReadmeAsset, communityListingReport, communityRevocation, compatibleCommunityRelease, parseCommunityFeed, parseCommunityReadme, type CommunityRevocation } from "../src/core/community-catalog.ts";
import { createCommunityPluginCatalog } from "../src/server/community-plugin-catalog.ts";
import { createPluginHost, type PluginHostDependencies } from "../src/server/plugin-host.ts";
import { createPluginTransport } from "../src/server/plugin-transport.ts";
import { readCommunityPluginZip } from "../src/server/community-plugin-zip.ts";
import { publishCatalogFiles, removeCatalogFiles } from "../src/server/community-plugin-files.ts";
import coreIds from "../core-plugins.json";
import { recoverPluginTaskRecords } from "../src/store/plugin-task-records.ts";

const id = "fixture-plugin", repo = "example/fixture-plugin";
const manifest = (version: string, extra = {}) => JSON.stringify({ id, version, name: "Fixture plugin", minAppVersion: "0.7.0", apiVersion: 1, backend: "backend.cjs", main: "main.js", ...extra });
const backend = (value: string) => `exports.activate = ctx => { ctx.handle('proof', () => ${JSON.stringify(value)}); ctx.cleanup(() => ctx.learning.history.push('cleanup')); };`;
const frontend = "export function activate() {}";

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
function fixture(t: TestContext) {
	const root = fs.mkdtempSync(path.join(tmpdir(), "lh-catalog-test-"));
	const directory = path.join(root, "plugins"), core = path.join(root, "core"), state = path.join(root, "plugins-state.json");
	const history: string[] = [];
	const hooks: { enter?: () => void; pending?: Promise<void>; communityEnabled?: () => void } = {};
	const modeEvents: boolean[] = [], installationErrors: Record<string, string> = {};
	const deps: PluginHostDependencies = { directory, appVersion: "0.7.0", installationErrors, onChange: mode => modeEvents.push(mode), core: { directory: core, dataDirectory: path.join(root, "core-data"), ids: ["official"] },
		onCommunityEnabled: () => hooks.communityEnabled?.(),
		createServices: () => { history.push("activate"); return { learning: { history, hooks }, agents: { dispose() {} }, workers: { dispose() {} } } as never; } };
	const hosts = new Set<ReturnType<typeof createPluginHost>>();
	function newHost() { const h = createPluginHost(deps); hosts.add(h); return h; }
	let host = newHost();
	t.after(async () => { await Promise.all([...hosts].map(h => h.dispose())); fs.rmSync(root, { recursive: true, force: true }); });
	let bytes: Buffer = build();
	let current = release(bytes), delisted = false, feedDown = false;
	let revoked: CommunityRevocation[] | undefined;
	let assetResponse: Response | undefined, readmeResponse: Response | undefined;
	const snapshot = { repository: repo, commit: "a".repeat(40), path: "README.md", markdown: "# Fixture README" };
	const fetched: string[] = [];
	const catalog = createCommunityPluginCatalog({ appVersion: deps.appVersion, coreIds: ["official"], getHost: async () => { await host.initialize(); return host; }, fetch: async (input, options) => {
		const url = String(input); fetched.push(url);
		assert.equal(options?.credentials, "omit");
		assert.equal(options?.redirect, "manual");
		if (url === COMMUNITY_FEED_URL) return feedDown ? new Response("missing", { status: 404 }) : Response.json({ schemaVersion: 1, plugins: delisted ? [] : [{ id, name: "Fixture plugin", author: "Example", description: "A test fixture", repository: repo, releases: [current] }], ...(revoked ? { revoked } : {}) });
		if (url === communityReadmeAsset(id, current.sha256)) return readmeResponse ?? Response.json(snapshot);
		assert.equal(url, `https://github.com/${repo}/releases/download/${current.tag}/${current.asset}`);
		return assetResponse ?? new Response(Uint8Array.from(bytes));
	} });
	const request = () => new Request("http://localhost/api/plugin-catalog");
	return { directory, core, state, history, hooks, fetched, catalog, modeEvents, installationErrors, get host() { return host; },
		async restart() { await host.dispose(); host = newHost(); await host.initialize(); },
		async browse() { const response = await catalog.list(request()); return { status: response.status, body: await response.json() }; },
		install(action = "Install", sha256 = current.sha256) { return catalog.install(id, new Request(request(), { method: "POST", body: JSON.stringify({ action, sha256 }) })); },
		uninstall(revision = host.list().find(p => p.id === id)?.revision ?? "a".repeat(64), repository = repo) { return catalog.uninstall(id, new Request(request(), { method: "DELETE", body: JSON.stringify({ revision, repository }) })); },
		setBuild(zipBytes: Buffer, version?: string) { bytes = zipBytes; current = release(bytes, version); },
		setResponse(response?: Response) { assetResponse = response; }, delist() { delisted = true; },
		revoke(list?: CommunityRevocation[]) { revoked = list; }, setFeedDown(down: boolean) { feedDown = down; },
		readme(sha256 = current.sha256, pluginId = id) { return catalog.readme(pluginId, new Request(`${request().url}/${pluginId}?sha256=${sha256}`)); },
		setReadme(response?: Response) { readmeResponse = response; }, snapshot,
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
	// Delisting alone does not revoke a local build; a revocation entry does (tested below).
	f.delist(); assert.equal((await f.browse()).body.offers.length, 0);
	assert.equal((await f.install("Update")).status, 409);
	await f.host.setEnabled(id, true);
	// The test restarts the host but not Node's CJS module cache; a real process restart clears it.
	assert.equal(f.host.list().find(p => p.id === id)?.manifest?.version, "1.1.0");
});

test("revocation entries parse strictly, stay optional, and match catalog installs by id, repository and version", () => {
	assert.deepEqual(parseCommunityFeed({ schemaVersion: 1, plugins: [] }).revoked, []);
	const revoked = parseCommunityFeed({ schemaVersion: 1, plugins: [], revoked: [{ id, repository: repo, versions: ["1.0.0"], reason: "Steals tokens", note: "ignored" }, { id: "gone-bad", repository: "evil/gone-bad", reason: "Malicious author" }] }).revoked;
	assert.deepEqual(revoked, [{ id, repository: repo, versions: ["1.0.0"], reason: "Steals tokens" }, { id: "gone-bad", repository: "evil/gone-bad", reason: "Malicious author" }]);
	for (const entry of [{ id, repository: "not a repo", reason: "x" }, { id, repository: repo, versions: [], reason: "x" }, { id, repository: repo, versions: ["1.0.0", "1.0.0"], reason: "x" }, { id, repository: repo, versions: ["v1"], reason: "x" }, { id, repository: repo, reason: " " }, { id: "Bad_ID", repository: repo, reason: "x" }]) {
		assert.throws(() => parseCommunityFeed({ schemaVersion: 1, plugins: [], revoked: [entry] }), /revocation/, JSON.stringify(entry));
	}
	assert.throws(() => parseCommunityFeed({ schemaVersion: 1, plugins: [], revoked: {} }), /revocations/);
	assert.equal(communityRevocation(revoked, id, repo, "1.0.0"), "Steals tokens");
	assert.equal(communityRevocation(revoked, id, repo, "1.1.0"), undefined);
	assert.equal(communityRevocation(revoked, id, "fork/fixture-plugin", "1.0.0"), undefined);
	assert.equal(communityRevocation(revoked, "gone-bad", "evil/gone-bad", "9.9.9"), "Malicious author");
});

test("a revocation turns off and blocks a running catalog install, survives restart offline, and a fixed version can update", async t => {
	const f = fixture(t); await f.host.setCommunityEnabled(true);
	assert.equal((await f.install()).status, 200);
	await f.host.setEnabled(id, true); assert.equal(await f.host.call(id, "proof"), "1.0.0");
	f.revoke([{ id, repository: repo, versions: ["1.0.0"], reason: "Steals tokens" }]);
	await f.catalog.refreshRevocations();
	assert.deepEqual(f.history, ["activate", "cleanup"]);
	const info = () => f.host.list().find(p => p.id === id)!;
	assert.equal(info().enabled, false); assert.equal(info().revoked, "Steals tokens");
	await assert.rejects(f.host.call(id, "proof"), /disabled/);
	const saved = JSON.parse(fs.readFileSync(f.state, "utf8"));
	assert.equal(saved.enabled[id], false); assert.deepEqual(saved.revoked, [{ id, repository: repo, versions: ["1.0.0"], reason: "Steals tokens" }]);
	await assert.rejects(f.host.setEnabled(id, true), /catalog revoked this plugin: Steals tokens/);
	const offer = (await f.browse()).body.offers[0];
	assert.equal(offer.release, null, "Browse never offers a revoked version"); assert.equal(offer.action, null);
	assert.equal((await f.install()).status, 409);
	assert.ok(fs.existsSync(path.join(f.directory, id, "dist", "manifest.json")), "files are kept");
	// The cached list applies before activation even when the feed is unreachable.
	f.setFeedDown(true);
	fs.writeFileSync(f.state, JSON.stringify({ ...saved, enabled: { [id]: true } }));
	await f.restart(); await f.catalog.refreshRevocations();
	assert.deepEqual(f.history, ["activate", "cleanup"]); assert.equal(info().revoked, "Steals tokens"); assert.equal(info().enabled, false);
	await f.host.setEnabled(id, false); // Clear the hand-written enable bit; a real revocation already wrote false.
	// An unrevoked release is the fix path.
	f.setFeedDown(false); f.setBuild(build("1.1.0"), "1.1.0");
	assert.equal((await f.browse()).body.offers[0].action, "Update");
	assert.equal((await f.install("Update")).status, 200);
	assert.equal(info().revoked, undefined);
	await f.restart(); await f.host.setEnabled(id, true);
	assert.equal(info().enabled, true); assert.equal(info().manifest?.version, "1.1.0");
});

test("withdrawing a revocation unblocks Enable without turning the plugin on; manual installs and Off are untouched", async t => {
	const f = fixture(t);
	let optIns = 0; f.hooks.communityEnabled = () => { optIns++; };
	// Off: no feed request, even for the background check.
	await f.host.initialize(); await f.catalog.refreshRevocations();
	assert.deepEqual(f.fetched, []); assert.equal(optIns, 0);
	await f.host.setCommunityEnabled(true); assert.equal(optIns, 1);
	assert.equal((await f.install()).status, 200);
	await f.host.setEnabled(id, true);
	f.revoke([{ id, repository: repo, reason: "Every version is malicious" }]);
	await f.catalog.refreshRevocations();
	assert.equal(f.host.list().find(p => p.id === id)?.revoked, "Every version is malicious");
	f.revoke([]); await f.catalog.refreshRevocations();
	const info = f.host.list().find(p => p.id === id)!;
	assert.equal(info.revoked, undefined); assert.equal(info.enabled, false);
	await f.host.setEnabled(id, true); assert.equal(await f.host.call(id, "proof"), "1.0.0");
	// A failed check keeps the cached list.
	f.revoke([{ id, repository: repo, reason: "Cached" }]); await f.catalog.refreshRevocations();
	f.setFeedDown(true); f.revoke([]); await f.catalog.refreshRevocations();
	assert.equal(f.host.list().find(p => p.id === id)?.revoked, "Cached");
	// A copy the catalog did not install never matches, even with the same ID.
	const manual = fixture(t); await manual.host.setCommunityEnabled(true);
	const dist = path.join(manual.directory, id, "dist"); fs.mkdirSync(dist, { recursive: true });
	fs.writeFileSync(path.join(dist, "manifest.json"), manifest("1.0.0")); fs.writeFileSync(path.join(dist, "backend.cjs"), backend("manual")); fs.writeFileSync(path.join(dist, "main.js"), frontend);
	await manual.host.refresh(); await manual.host.setEnabled(id, true);
	manual.revoke([{ id, repository: repo, reason: "Not this copy" }]); await manual.catalog.refreshRevocations();
	assert.equal(manual.host.list().find(p => p.id === id)?.revoked, undefined); assert.equal(manual.host.list().find(p => p.id === id)?.enabled, true);
});

test("background revocation checks repeat on their interval while community plugins are on", async t => {
	const f = fixture(t); await f.host.setCommunityEnabled(true);
	const stop = f.catalog.startRevocationChecks(5);
	t.after(stop);
	await new Promise(resolve => setTimeout(resolve, 40));
	stop();
	assert.ok(f.fetched.filter(url => url === COMMUNITY_FEED_URL).length >= 2);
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
	f.setResponse(new Response("partial")); assert.equal((await f.install()).status, 409);
	f.setResponse(new Response(null, { status: 302, headers: { location: "https://example.invalid/artifact" } })); assert.equal((await f.install()).status, 503);
	f.setResponse(); f.setBuild(build("1.0.0", "", [], manifest("2.0.0"))); assert.equal((await f.install()).status, 409);
	f.setBuild(build("1.0.0", "", [], manifest("1.0.0", { main: "missing.js" }))); assert.equal((await f.install()).status, 409);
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

test("staged publication rolls back the old build if state commit fails", t => {
	const f = fixture(t), dir = path.join(f.directory, id);
	fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
	fs.writeFileSync(path.join(dir, "dist", "old.txt"), "old");
	assert.throws(() => publishCatalogFiles(f.directory, id, new Map([["new.txt", Buffer.from("new")]]), "update", () => { throw new Error("state failure"); }), /state failure/);
	assert.deepEqual(fs.readdirSync(path.join(dir, "dist")), ["old.txt"]);
	assert.deepEqual(fs.readdirSync(f.directory), [id]);
	assert.throws(() => removeCatalogFiles(f.directory, id, "0".repeat(64)), /installed build changed/);
	assert.deepEqual(fs.readdirSync(path.join(dir, "dist")), ["old.txt"], "failed removal restores the build");
	fs.rmSync(path.join(dir, "dist"), { recursive: true });
	fs.mkdirSync(path.join(dir, "data")); fs.writeFileSync(path.join(dir, "data", "kept.txt"), "kept");
	assert.throws(() => publishCatalogFiles(f.directory, id, new Map([["new.txt", Buffer.from("new")]]), "reinstall", () => { throw new Error("state failure"); }), /state failure/);
	assert.equal(fs.existsSync(path.join(dir, "dist")), false);
	assert.equal(fs.readFileSync(path.join(dir, "data", "kept.txt"), "utf8"), "kept");
});
