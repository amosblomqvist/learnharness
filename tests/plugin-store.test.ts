import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import * as zlib from "node:zlib";
import {
	PluginStoreError,
	compareSemver,
	createPluginStoreService,
	fetchWithRedirectGuard,
	isSafeRelativePath,
	killProcessTree,
	parseStoreRegistry,
	renameWithRetry,
	resolveRegistrySource,
	type PluginStoreHost,
} from "../src/server/plugin-store.ts";
import type { PluginInfo } from "../src/core/plugins.ts";
import { authEnvRecord } from "../src/core/auth-env.ts";
import { GET as storeGetRoute } from "../app/api/plugins/store/route.ts";
import { POST as storeInstallPostRoute } from "../app/api/plugins/store/install/route.ts";

const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];

function createTarBuffer(entries: Array<{ name: string; content?: string; type?: "0" | "2" | "5"; linkname?: string }>): Buffer {
	const blocks: Buffer[] = [];
	for (const entry of entries) {
		const header = Buffer.alloc(512, 0);
		const isDir = entry.type === "5";
		const isSymlink = entry.type === "2";
		const data = !isDir && !isSymlink ? Buffer.from(entry.content ?? "", "utf8") : Buffer.alloc(0);

		header.write(entry.name, 0, 100, "utf8");
		header.write(isDir ? "0000755\0" : "0000644\0", 100, 8, "ascii");
		header.write("0000000\0", 108, 8, "ascii");
		header.write("0000000\0", 116, 8, "ascii");
		header.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
		header.write("00000000000\0", 136, 12, "ascii");
		header.fill(0x20, 148, 156);
		header.write(entry.type ?? "0", 156, 1, "ascii");
		if (entry.linkname) {
			header.write(entry.linkname, 157, 100, "utf8");
		}
		header.write("ustar\0", 257, 6, "ascii");
		header.write("00", 263, 2, "ascii");

		let checksum = 0;
		for (let i = 0; i < 512; i++) checksum += header[i]!;
		header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");

		blocks.push(header);
		if (data.length > 0) {
			blocks.push(data);
			const rem = data.length % 512;
			if (rem !== 0) blocks.push(Buffer.alloc(512 - rem, 0));
		}
	}
	blocks.push(Buffer.alloc(1024, 0));
	return zlib.gzipSync(Buffer.concat(blocks));
}

function createValidPluginTarGz(options: {
	rootPrefix?: string;
	pluginPath?: string;
	pluginId?: string;
	version?: string;
	minAppVersion?: string;
	omitDist?: boolean;
	extraDistFiles?: Record<string, string>;
} = {}): Buffer {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-tar-gen-"));
	try {
		const prefix = options.rootPrefix ?? "repo-main";
		const pluginRel = options.pluginPath ?? "plugins/sample-plugin";
		const pluginId = options.pluginId ?? "sample-plugin";
		const base = path.join(tmp, prefix, pluginRel);
		fs.mkdirSync(base, { recursive: true });
		if (!options.omitDist) {
			fs.mkdirSync(path.join(base, "dist"), { recursive: true });
			fs.writeFileSync(
				path.join(base, "dist/manifest.json"),
				JSON.stringify({
					apiVersion: 1,
					id: pluginId,
					name: "Sample Plugin",
					version: options.version ?? "1.2.0",
					minAppVersion: options.minAppVersion ?? "0.7.0",
					main: "main.js",
				}),
			);
			fs.writeFileSync(path.join(base, "dist/main.js"), `export function activate() { return "${options.version ?? "1.2.0"}"; }`);
			for (const [rel, content] of Object.entries(options.extraDistFiles ?? {})) {
				const full = path.join(base, "dist", rel);
				fs.mkdirSync(path.dirname(full), { recursive: true });
				fs.writeFileSync(full, content);
			}
		} else {
			fs.writeFileSync(path.join(base, "package.json"), JSON.stringify({ name: pluginId, scripts: { build: "echo built" } }));
		}
		const archive = path.join(tmp, "out.tar.gz");
		execFileSync("tar", ["-czf", archive, "-C", tmp, prefix]);
		return fs.readFileSync(archive);
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
}

describe("fetchWithRedirectGuard", () => {
	it("blocks private/loopback IPs via DNS lookup and unsafe redirect targets", async () => {
		await assert.rejects(
			() =>
				fetchWithRedirectGuard("https://evil.example.com/registry.json", {
					lookupFn: async () => [{ address: "127.0.0.1", family: 4 }],
					fetchFn: async () => new Response("nope"),
				}),
			(err: unknown) => err instanceof PluginStoreError && err.status === 400,
		);

		await assert.rejects(
			() =>
				fetchWithRedirectGuard("https://public.example.com/registry.json", {
					lookupFn: async (host) =>
						host === "10.0.0.1" ? [{ address: "10.0.0.1", family: 4 }] : [{ address: "93.184.216.34", family: 4 }],
					fetchFn: async () =>
						new Response(null, { status: 302, headers: { Location: "https://10.0.0.1/secret" } }),
				}),
			(err: unknown) => err instanceof PluginStoreError && err.status === 400,
		);
	});

	it("allows up to 5 redirects and rejects on the 6th redirect hop", async () => {
		const makeFetch = (redirectCount: number): typeof fetch => {
			let calls = 0;
			return async () => {
				calls++;
				if (calls <= redirectCount) {
					return new Response(null, { status: 302, headers: { Location: `https://cdn.example.com/hop-${calls}` } });
				}
				return new Response(JSON.stringify({ ok: true }), { status: 200 });
			};
		};

		const okRes = await fetchWithRedirectGuard("https://cdn.example.com/start", {
			lookupFn: publicLookup,
			fetchFn: makeFetch(5),
		});
		assert.equal(okRes.status, 200);

		await assert.rejects(
			() =>
				fetchWithRedirectGuard("https://cdn.example.com/start", {
					lookupFn: publicLookup,
					fetchFn: makeFetch(6),
				}),
			(err: unknown) => err instanceof PluginStoreError && err.status === 502 && /Too many redirects/i.test(err.message),
		);
	});
});

describe("registry parsing, paths, and semver", () => {
	it("validates relative paths, plugin IDs, mode icons, and semver comparisons", () => {
		assert.equal(isSafeRelativePath("plugins/sample"), true);
		assert.equal(isSafeRelativePath(".", { allowDot: true }), true);
		assert.equal(isSafeRelativePath("../escape", { allowDot: true }), false);
		assert.equal(isSafeRelativePath("/etc/passwd"), false);
		assert.equal(isSafeRelativePath("https://example.com/a"), false);
		assert.equal(isSafeRelativePath("plugins\\win"), false);

		assert.equal(compareSemver("0.7.1", "0.7.0"), 1);
		assert.equal(compareSemver("0.7.0", "0.7.0"), 0);
		assert.equal(compareSemver("0.6.9", "0.7.0"), -1);

		assert.throws(() =>
			parseStoreRegistry({
				plugins: [
					{
						id: "bad-path",
						name: "Bad",
						version: "1.0.0",
						minAppVersion: "0.7.0",
						path: "../outside",
					},
				],
			}),
		);

		assert.throws(() =>
			parseStoreRegistry({
				plugins: [
					{
						id: "bad-icon",
						name: "Bad Icon",
						version: "1.0.0",
						minAppVersion: "0.7.0",
						path: "plugins/bad-icon",
						modes: [{ id: "m1", name: "M1", description: "D", category: "C", icon: "NotARealIcon" }],
					},
				],
			}),
		);

		const parsed = parseStoreRegistry({
			plugins: [
				{
					id: "valid-plugin",
					name: "Valid Plugin",
					version: "1.1.0",
					minAppVersion: "0.7.0",
					path: "plugins/valid-plugin",
					readmePath: "plugins/valid-plugin/README.md",
					modes: [{ id: "quiz", name: "Quiz", description: "Practice", category: "Practice", icon: "Brain" }],
				},
			],
		});
		assert.equal(parsed.plugins.length, 1);
		assert.equal(parsed.plugins[0]!.modes?.[0]?.icon, "Brain");
	});

	it("resolves GitHub, raw.githubusercontent, and direct registry URLs", () => {
		const gh = resolveRegistrySource("https://github.com/MrJoelao/learnharness-plugins");
		assert.deepEqual(gh.github?.branches, ["main", "master"]);

		const ghBranch = resolveRegistrySource("https://github.com/MrJoelao/learnharness-plugins/tree/v2");
		assert.deepEqual(ghBranch.github?.branches, ["v2"]);

		const raw = resolveRegistrySource("https://raw.githubusercontent.com/MrJoelao/learnharness-plugins/dev/registry.json");
		assert.equal(raw.github?.owner, "MrJoelao");
		assert.deepEqual(raw.github?.branches, ["dev"]);
		assert.equal(raw.directRegistryUrl, "https://raw.githubusercontent.com/MrJoelao/learnharness-plugins/dev/registry.json");
	});
});

describe("plugin store service: catalog, cache, readme, install & update", () => {
	function makeFixture(options: {
		plugins?: PluginInfo[];
		appVersion?: string;
		repos?: Array<{ id: string; url: string; label?: string; enabled?: boolean }>;
		fetchFn: typeof fetch;
		buildPlugin?: (pluginDir: string) => Promise<void>;
		communityEnabled?: boolean;
	}) {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-store-test-"));
		const pluginsDir = path.join(tmp, "plugins");
		fs.mkdirSync(pluginsDir, { recursive: true });
		const pluginList: PluginInfo[] = [...(options.plugins ?? [])];
		const calls: unknown[] = [];
		let currentTime = 1_000_000;

		const host: PluginStoreHost = {
			list: () => pluginList,
			conflicts: () => [],
			communityEnabled: () => options.communityEnabled ?? true,
			refresh: async () => {
				calls.push("refresh");
			},
		};

		const service = createPluginStoreService({
			getHost: async () => host,
			getRepositories: () =>
				options.repos ?? [{ id: "default", url: "https://github.com/MrJoelao/learnharness-plugins", enabled: true }],
			pluginsDirectory: pluginsDir,
			appVersion: options.appVersion ?? "0.7.1",
			fetchFn: options.fetchFn,
			lookupFn: publicLookup,
			now: () => currentTime,
			buildPlugin: options.buildPlugin,
		});

		return {
			tmp,
			pluginsDir,
			pluginList,
			calls,
			service,
			advanceTime: (ms: number) => {
				currentTime += ms;
			},
			cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }),
		};
	}

	it("falls back from main to master, computes compatibility/updates, and caches only successes", async () => {
		let registryCalls = 0;
		let failMode = true;

		const fixture = makeFixture({
			plugins: [
				{
					id: "sample-plugin",
					origin: "community",
					enabled: true,
					status: "active",
					revision: "rev1",
					manifest: {
						apiVersion: 1,
						id: "sample-plugin",
						name: "Sample",
						version: "1.0.0",
						minAppVersion: "0.7.0",
						main: "main.js",
					},
				},
			],
			fetchFn: async (input) => {
				const url = String(input);
				registryCalls++;
				if (failMode) {
					return new Response("Server Error", { status: 500 });
				}
				if (url.endsWith("/main/registry.json")) {
					return new Response("Not Found", { status: 404 });
				}
				if (url.endsWith("/master/registry.json")) {
					return new Response(
						JSON.stringify({
							plugins: [
								{
									id: "sample-plugin",
									name: "Sample",
									version: "1.2.0",
									minAppVersion: "0.7.0",
									path: "plugins/sample-plugin",
									readmePath: "plugins/sample-plugin/README.md",
								},
								{
									id: "future-plugin",
									name: "Future",
									version: "1.0.0",
									minAppVersion: "0.9.0",
									path: "plugins/future-plugin",
								},
							],
						}),
						{ status: 200 },
					);
				}
				if (url.endsWith("/master/plugins/sample-plugin/README.md")) {
					return new Response("# Sample Readme", { status: 200 });
				}
				return new Response("Not Found", { status: 404 });
			},
		});

		try {
			const failedCatalog = await fixture.service.getStoreCatalog();
			assert.equal(failedCatalog.plugins.length, 0);
			assert.ok(failedCatalog.repositories[0]?.error);

			// Errors must NOT be cached
			failMode = false;
			const firstOk = await fixture.service.getStoreCatalog();
			assert.equal(firstOk.repositories[0]?.resolvedBranch, "master");
			assert.equal(firstOk.plugins.length, 2);

			const sample = firstOk.plugins.find((p) => p.id === "sample-plugin")!;
			assert.equal(sample.compatible, true);
			assert.equal(sample.installable, true);
			assert.equal(sample.updateAvailable, true);
			assert.equal(sample.installedVersion, "1.0.0");

			const future = firstOk.plugins.find((p) => p.id === "future-plugin")!;
			assert.equal(future.compatible, false);

			const callsAfterFirstOk = registryCalls;
			// Cached within 60s
			await fixture.service.getStoreCatalog();
			assert.equal(registryCalls, callsAfterFirstOk);

			// refresh: true bypasses cache
			await fixture.service.getStoreCatalog({ refresh: true });
			assert.ok(registryCalls > callsAfterFirstOk);

			// README fetch
			const readme = await fixture.service.getStorePluginReadme({
				sourceUrl: "https://github.com/MrJoelao/learnharness-plugins",
				pluginId: "sample-plugin",
			});
			assert.deepEqual(readme, { readme: "# Sample Readme" });
		} finally {
			fixture.cleanup();
		}
	});

	it("enforces 409 Conflict for core plugin IDs before downloading", async () => {
		let tarballFetched = false;
		const fixture = makeFixture({
			plugins: [
				{
					id: "core-flashcards",
					origin: "core",
					enabled: true,
					status: "active",
					revision: "core1",
					manifest: {
						apiVersion: 1,
						id: "core-flashcards",
						name: "Core Flashcards",
						version: "1.0.0",
						minAppVersion: "0.7.0",
						main: "main.js",
					},
				},
			],
			fetchFn: async (input) => {
				const url = String(input);
				if (url.endsWith("/registry.json")) {
					return new Response(
						JSON.stringify({
							plugins: [
								{
									id: "core-flashcards",
									name: "Core Flashcards",
									version: "2.0.0",
									minAppVersion: "0.7.0",
									path: "plugins/core-flashcards",
								},
							],
						}),
						{ status: 200 },
					);
				}
				tarballFetched = true;
				return new Response(new Uint8Array(), { status: 200 });
			},
		});

		try {
			await assert.rejects(
				() =>
					fixture.service.installStorePlugin({
						sourceUrl: "https://github.com/MrJoelao/learnharness-plugins",
						pluginId: "core-flashcards",
					}),
				(err: unknown) => err instanceof PluginStoreError && err.status === 409,
			);
			assert.equal(tarballFetched, false);
		} finally {
			fixture.cleanup();
		}
	});

	it("refuses browsing and installing while community plugins are off, without downloading", async () => {
		let tarballFetched = false;
		const fixture = makeFixture({
			communityEnabled: false,
			fetchFn: async (input) => {
				if (String(input).endsWith("/registry.json")) {
					return new Response(JSON.stringify({ plugins: [{ id: "sample-plugin", name: "Sample", version: "1.0.0", minAppVersion: "0.7.0", path: "plugins/sample-plugin" }] }), { status: 200 });
				}
				tarballFetched = true;
				return new Response(new Uint8Array(), { status: 200 });
			},
		});
		try {
			const off = (err: unknown) => err instanceof PluginStoreError && err.status === 409;
			await assert.rejects(() => fixture.service.getStoreCatalog(), off);
			await assert.rejects(() => fixture.service.installStorePlugin({ sourceUrl: "https://github.com/MrJoelao/learnharness-plugins", pluginId: "sample-plugin" }), off);
			assert.equal(tarballFetched, false);
			assert.equal(fs.existsSync(path.join(fixture.pluginsDir, "sample-plugin")), false);
		} finally {
			fixture.cleanup();
		}
	});

	it("rejects tarballs with path traversal or symlinks before extracting", async () => {
		for (const badTar of [
			createTarBuffer([{ name: "../escape.txt", content: "bad" }]),
			createTarBuffer([{ name: "/abs/evil.txt", content: "bad" }]),
			createTarBuffer([{ name: "repo-main/plugins/sample-plugin/dist/link", type: "2", linkname: "/etc/passwd" }]),
		]) {
			const fixture = makeFixture({
				fetchFn: async (input) => {
					const url = String(input);
					if (url.endsWith("/registry.json")) {
						return new Response(
							JSON.stringify({
								plugins: [
									{
										id: "sample-plugin",
										name: "Sample",
										version: "1.0.0",
										minAppVersion: "0.7.0",
										path: "plugins/sample-plugin",
									},
								],
							}),
							{ status: 200 },
						);
					}
					return new Response(new Uint8Array(badTar), { status: 200 });
				},
			});

			try {
				await assert.rejects(
					() =>
						fixture.service.installStorePlugin({
							sourceUrl: "https://github.com/MrJoelao/learnharness-plugins",
							pluginId: "sample-plugin",
						}),
					(err: unknown) => err instanceof PluginStoreError && err.status === 502,
				);
				assert.equal(fs.existsSync(path.join(fixture.pluginsDir, "sample-plugin")), false);
			} finally {
				fixture.cleanup();
			}
		}
	});

	it("installs new plugin (left off, restartRequired=false) and updates loaded plugin (preserving data, restartRequired=true)", async () => {
		const tarV1 = createValidPluginTarGz({ version: "1.0.0" });
		const tarV2 = createValidPluginTarGz({ version: "1.2.0" });
		let currentTar = tarV1;

		const fixture = makeFixture({
			fetchFn: async (input) => {
				const url = String(input);
				if (url.endsWith("/registry.json")) {
					return new Response(
						JSON.stringify({
							plugins: [
								{
									id: "sample-plugin",
									name: "Sample",
									version: "1.2.0",
									minAppVersion: "0.7.0",
									path: "plugins/sample-plugin",
								},
							],
						}),
						{ status: 200 },
					);
				}
				return new Response(new Uint8Array(currentTar), { status: 200 });
			},
		});

		try {
			// 1. Fresh install
			const installRes = await fixture.service.installStorePlugin({
				sourceUrl: "https://github.com/MrJoelao/learnharness-plugins",
				pluginId: "sample-plugin",
			});
			assert.equal(installRes.ok, true);
			assert.equal(installRes.restartRequired, false);
			assert.deepEqual(fixture.calls, ["refresh"]);
			assert.equal(
				fs.existsSync(path.join(fixture.pluginsDir, "sample-plugin/dist/manifest.json")),
				true,
			);
			const meta = JSON.parse(
				fs.readFileSync(path.join(fixture.pluginsDir, "sample-plugin/.store-source.json"), "utf8"),
			) as { sourceUrl: string };
			assert.equal(meta.sourceUrl, "https://github.com/MrJoelao/learnharness-plugins");

			// Simulate plugin data & loaded state in host
			fs.mkdirSync(path.join(fixture.pluginsDir, "sample-plugin/data"), { recursive: true });
			fs.writeFileSync(path.join(fixture.pluginsDir, "sample-plugin/data/user.json"), '{"keep":true}');
			fixture.pluginList.push({
				id: "sample-plugin",
				origin: "community",
				enabled: true,
				status: "active",
				revision: "rev1",
				manifest: {
					apiVersion: 1,
					id: "sample-plugin",
					name: "Sample",
					version: "1.0.0",
					minAppVersion: "0.7.0",
					main: "main.js",
				},
			});
			fixture.calls.length = 0;
			currentTar = tarV2;

			// 2. Update already-loaded plugin
			const updateRes = await fixture.service.installStorePlugin({
				sourceUrl: "https://github.com/MrJoelao/learnharness-plugins",
				pluginId: "sample-plugin",
			});
			assert.equal(updateRes.ok, true);
			assert.equal(updateRes.restartRequired, true);
			assert.deepEqual(fixture.calls, ["refresh"]);
			assert.equal(
				fs.readFileSync(path.join(fixture.pluginsDir, "sample-plugin/data/user.json"), "utf8"),
				'{"keep":true}',
			);
			const updatedManifest = JSON.parse(
				fs.readFileSync(path.join(fixture.pluginsDir, "sample-plugin/dist/manifest.json"), "utf8"),
			) as { version: string };
			assert.equal(updatedManifest.version, "1.2.0");
		} finally {
			fixture.cleanup();
		}
	});

	it("runs conditional build when dist/manifest.json is absent and package.json is present", async () => {
		const tarSourceOnly = createValidPluginTarGz({ omitDist: true });
		let builtDir: string | null = null;

		const fixture = makeFixture({
			fetchFn: async (input) => {
				const url = String(input);
				if (url.endsWith("/registry.json")) {
					return new Response(
						JSON.stringify({
							plugins: [
								{
									id: "sample-plugin",
									name: "Sample",
									version: "1.0.0",
									minAppVersion: "0.7.0",
									path: "plugins/sample-plugin",
								},
							],
						}),
						{ status: 200 },
					);
				}
				return new Response(new Uint8Array(tarSourceOnly), { status: 200 });
			},
			buildPlugin: async (pluginDir) => {
				builtDir = pluginDir;
				fs.mkdirSync(path.join(pluginDir, "dist"), { recursive: true });
				fs.writeFileSync(
					path.join(pluginDir, "dist/manifest.json"),
					JSON.stringify({
						apiVersion: 1,
						id: "sample-plugin",
						name: "Sample",
						version: "1.0.0",
						minAppVersion: "0.7.0",
						main: "main.js",
					}),
				);
				fs.writeFileSync(path.join(pluginDir, "dist/main.js"), "export function activate() {}");
			},
		});

		try {
			const res = await fixture.service.installStorePlugin({
				sourceUrl: "https://github.com/MrJoelao/learnharness-plugins",
				pluginId: "sample-plugin",
			});
			assert.equal(res.ok, true);
			assert.ok(builtDir);
		} finally {
			fixture.cleanup();
		}
	});
});

describe("default plugin build (real npm)", () => {
	if (process.platform === "win32") return; // POSIX build scripts
	/** A source-only plugin whose build script records the environment it received. */
	function sourceTarball(): Buffer {
		const build = `const fs = require("node:fs");
fs.mkdirSync("dist");
fs.writeFileSync("dist/manifest.json", JSON.stringify({ apiVersion: 1, id: "sample-plugin", name: "Sample", version: "1.0.0", minAppVersion: "0.7.0", main: "main.js" }));
fs.writeFileSync("dist/main.js", "export function activate() {}");
fs.writeFileSync("dist/env.json", JSON.stringify(process.env));`;
		return createTarBuffer([
			{ name: "repo-main/plugins/sample-plugin/package.json", content: JSON.stringify({ name: "sample-plugin", version: "1.0.0", scripts: { build: "node build.cjs" } }) },
			{ name: "repo-main/plugins/sample-plugin/build.cjs", content: build },
		]);
	}

	function service() {
		const pluginsDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-store-npm-"));
		const tar = sourceTarball();
		const store = createPluginStoreService({
			getHost: async () => ({ list: () => [], conflicts: () => [], refresh: async () => {} }),
			getRepositories: () => [{ id: "default", url: "https://github.com/MrJoelao/learnharness-plugins", enabled: true }],
			pluginsDirectory: pluginsDir,
			appVersion: "0.7.1",
			lookupFn: publicLookup,
			fetchFn: async (input) => String(input).endsWith("/registry.json")
				? new Response(JSON.stringify({ plugins: [{ id: "sample-plugin", name: "Sample", version: "1.0.0", minAppVersion: "0.7.0", path: "plugins/sample-plugin" }] }))
				: new Response(new Uint8Array(tar)),
		});
		const install = () => store.installStorePlugin({ sourceUrl: "https://github.com/MrJoelao/learnharness-plugins", pluginId: "sample-plugin" });
		return { pluginsDir, install, cleanup: () => fs.rmSync(pluginsDir, { recursive: true, force: true }) };
	}

	async function withEnv(values: Record<string, string>, run: () => Promise<void>) {
		const before = new Map(Object.keys(values).map((name) => [name, process.env[name]]));
		Object.assign(process.env, values);
		try {
			await run();
		} finally {
			for (const [name, value] of before) {
				if (value === undefined) delete process.env[name];
				else process.env[name] = value;
			}
		}
	}

	it("builds without LearnHarness keys or server settings, keeping the user's environment", async () => {
		const { fillGap } = authEnvRecord();
		const fixture = service();
		const hidden = {
			LH_FIXTURE_STORED_KEY: "x", FIXTURE_API_KEY: "stored-secret", LH_DESKTOP_API_SECRET: "x", NODE_ENV: "production",
			PORT: "1234", HOSTNAME: "127.0.0.1", ELECTRON_RUN_AS_NODE: "1", __NEXT_PRIVATE_FIXTURE: "x",
		};
		const kept = { npm_config_fixture: "yes", HTTPS_PROXY: "http://proxy.invalid:8080" };
		fillGap.add("FIXTURE_API_KEY");
		try {
			await withEnv({ ...hidden, ...kept }, async () => {
				await fixture.install();
			});
			const env = JSON.parse(fs.readFileSync(path.join(fixture.pluginsDir, "sample-plugin/dist/env.json"), "utf8"));
			// npm sets some of these itself; ours must not reach it.
			for (const [name, value] of Object.entries(hidden)) assert.notEqual(env[name], value, name);
			for (const [name, value] of Object.entries(kept)) assert.equal(env[name], value, name);
			assert.ok(env.PATH && env.HOME);
		} finally {
			fillGap.delete("FIXTURE_API_KEY");
			fixture.cleanup();
		}
	});

	it("says Node.js and npm are required when npm is not in PATH", async () => {
		const fixture = service();
		const bin = path.join(fixture.pluginsDir, "bin");
		fs.mkdirSync(bin);
		// The archive step needs tar (and gzip); npm must stay missing.
		for (const tool of ["tar", "gzip"]) {
			fs.symlinkSync(execFileSync("/bin/sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim(), path.join(bin, tool));
		}
		try {
			await withEnv({ PATH: bin }, async () => {
				await assert.rejects(fixture.install, /Node\.js and npm are required to install plugins, but npm was not found in PATH/);
			});
		} finally {
			fixture.cleanup();
		}
	});
});

describe("Windows install helpers", () => {
	const locked = () => Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });

	it("waits without blocking and retries a briefly locked rename", async () => {
		const waits: number[] = [];
		let attempts = 0;
		await renameWithRetry("a", "b", {
			platform: "win32",
			rename: () => {
				if (++attempts < 3) throw locked();
			},
			wait: async (ms) => void waits.push(ms),
		});
		assert.equal(attempts, 3);
		assert.deepEqual(waits, [50, 100]);
	});

	it("tells the user to restart when files stay locked", async () => {
		let attempts = 0;
		await assert.rejects(
			renameWithRetry("a", "b", {
				platform: "win32",
				rename: () => {
					attempts++;
					throw locked();
				},
				wait: async () => {},
			}),
			(error: unknown) => error instanceof PluginStoreError && error.status === 409 && /Restart LearnHarness/.test(error.message),
		);
		assert.equal(attempts, 10);
	});

	it("does not retry or rewrite errors off Windows", async () => {
		const error = locked();
		await assert.rejects(
			renameWithRetry("a", "b", { platform: "linux", rename: () => { throw error; }, wait: async () => assert.fail("waited") }),
			(thrown) => thrown === error,
		);
	});

	it("bounds taskkill to 5s and falls back to killing the child", async () => {
		const signals: unknown[] = [];
		let timeout: number | undefined;
		await killProcessTree(
			{ pid: 1234, kill: (signal) => (signals.push(signal), true) },
			{
				platform: "win32",
				run: async (_file, _args, options) => {
					timeout = options.timeout;
					throw new Error("timed out");
				},
			},
		);
		assert.equal(timeout, 5000);
		assert.deepEqual(signals, ["SIGKILL"]);
	});
});

describe("API route input validation", () => {
	it("GET /api/plugins/store?readme=1 validates required query params", async () => {
		const res = await storeGetRoute(new Request("http://localhost/api/plugins/store?readme=1"));
		assert.equal(res.status, 400);
	});

	it("POST /api/plugins/store/install validates JSON body and pluginId", async () => {
		const badJson = await storeInstallPostRoute(new Request("http://localhost/api/plugins/store/install", { method: "POST", body: "{" }));
		assert.equal(badJson.status, 400);

		const badId = await storeInstallPostRoute(
			new Request("http://localhost/api/plugins/store/install", {
				method: "POST",
				body: JSON.stringify({ sourceUrl: "https://github.com/a/b", pluginId: "../evil" }),
			}),
		);
		assert.equal(badId.status, 400);
	});
});
