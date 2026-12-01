import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const testData = mkdtempSync(join(tmpdir(), "lh-plugin-sources-settings-"));
process.env.LH_DATA_DIR = testData;
after(() => rmSync(testData, { recursive: true, force: true }));

const {
	DEFAULT_PLUGIN_SOURCES,
	FACTORY_SETTINGS,
	MAX_PLUGIN_SOURCES,
	normalizeAndValidatePluginSourceUrl,
	resolveSettings,
	sanitizeUserSettings,
} = await import("../src/core/index.ts");
const { SETTINGS_SECTIONS } = await import("../src/server/settings-body.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");
const { PUT } = await import("../app/api/settings/[section]/route.ts");

async function putPluginSources(body: unknown) {
	return PUT(
		new Request("http://localhost/api/settings/pluginSources", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		}),
		{ params: Promise.resolve({ section: "pluginSources" }) },
	);
}

describe("pluginSources core settings & resolution", () => {
	it("FACTORY_SETTINGS pins DEFAULT_PLUGIN_SOURCES", () => {
		assert.deepEqual(DEFAULT_PLUGIN_SOURCES, [
			{
				id: "default-learnharness-plugins",
				url: "https://github.com/MrJoelao/learnharness-plugins",
				label: "LearnHarness Plugins",
				enabled: true,
			},
		]);
		assert.deepEqual(FACTORY_SETTINGS.pluginSources, {
			repositories: DEFAULT_PLUGIN_SOURCES,
		});
	});

	it("sanitizeUserSettings preserves explicit repositories: [] and {}", () => {
		const emptyList = sanitizeUserSettings({
			version: 1,
			pluginSources: { repositories: [] },
		});
		assert.deepEqual(emptyList?.pluginSources, { repositories: [] });

		const emptySection = sanitizeUserSettings({
			version: 1,
			pluginSources: {},
		});
		assert.deepEqual(emptySection?.pluginSources, {});
	});

	it("sanitizeUserSettings drops non-object pluginSources instead of passing it through as unknown key", () => {
		for (const bad of ["nope", 123, null, ["https://github.com/a/b"]]) {
			const out = sanitizeUserSettings({ version: 1, pluginSources: bad });
			assert.equal("pluginSources" in (out ?? {}), false, String(bad));
		}
	});

	it("sanitizeUserSettings normalizes valid repos and drops invalid/SSRF/duplicate entries", () => {
		const out = sanitizeUserSettings({
			version: 1,
			pluginSources: {
				repositories: [
					{ url: "acme/plugins", label: "  Acme  " },
					{ url: "https://github.com/acme/plugins/", enabled: false },
					{ url: "http://github.com/acme/insecure" },
					{ url: "https://127.0.0.1/evil" },
					"not-an-object",
				],
			},
		});
		assert.deepEqual(out?.pluginSources, {
			repositories: [
				{
					id: "github-com-acme-plugins",
					url: "https://github.com/acme/plugins",
					label: "Acme",
					enabled: true,
				},
			],
		});
	});

	it("resolveSettings returns factory default when absent/{}, and [] when explicitly emptied", () => {
		assert.deepEqual(resolveSettings(null).pluginSources.repositories, DEFAULT_PLUGIN_SOURCES);
		assert.deepEqual(resolveSettings({ version: 1 }).pluginSources.repositories, DEFAULT_PLUGIN_SOURCES);
		assert.deepEqual(resolveSettings({ version: 1, pluginSources: {} }).pluginSources.repositories, DEFAULT_PLUGIN_SOURCES);
		assert.deepEqual(resolveSettings({ version: 1, pluginSources: { repositories: [] } }).pluginSources.repositories, []);

		const custom = [{ id: "custom", url: "https://github.com/org/repo", enabled: true }];
		assert.deepEqual(
			resolveSettings({ version: 1, pluginSources: { repositories: custom } }).pluginSources.repositories,
			custom,
		);
	});
});

describe("SETTINGS_SECTIONS.pluginSources & normalizeAndValidatePluginSourceUrl", () => {
	const parse = SETTINGS_SECTIONS.pluginSources;

	it("parses {} as {} (reset to factory default)", () => {
		assert.deepEqual(parse({}), { ok: true, settings: {} });
	});

	it("normalizes GitHub owner/repo shorthand and https:// URLs with defaults", () => {
		const res = parse({
			repositories: [
				{ url: "MrJoelao/learnharness-plugins" },
				{ id: " My Custom ", url: "https://example.com/plugins/", label: "  Example  ", enabled: false },
			],
		});
		assert.deepEqual(res, {
			ok: true,
			settings: {
				repositories: [
					{
						id: "github-com-mrjoelao-learnharness-plugins",
						url: "https://github.com/MrJoelao/learnharness-plugins",
						enabled: true,
					},
					{
						id: "my-custom",
						url: "https://example.com/plugins",
						label: "Example",
						enabled: false,
					},
				],
			},
		});
	});

	it("rejects non-HTTPS schemes and embedded credentials", () => {
		for (const bad of [
			"http://github.com/acme/repo",
			"ftp://github.com/acme/repo",
			"file:///etc/passwd",
			"git://github.com/acme/repo",
			"https://user:pass@github.com/acme/repo",
			"https://token@github.com/acme/repo",
		]) {
			assert.equal(normalizeAndValidatePluginSourceUrl(bad).ok, false, bad);
			assert.equal(parse({ repositories: [{ url: bad }] }).ok, false, bad);
		}
	});

	it("rejects SSRF private/loopback/link-local/unspecified hosts and IPs", () => {
		const blocked = [
			"https://localhost/repo",
			"https://sub.localhost/repo",
			"https://127.0.0.1/repo",
			"https://127.1.2.3/repo",
			"https://0.0.0.0/repo",
			"https://169.254.169.254/latest/meta-data",
			"https://10.0.0.1/repo",
			"https://192.168.1.10/repo",
			"https://172.16.0.1/repo",
			"https://172.31.255.254/repo",
			"https://[::1]/repo",
			"https://[::]/repo",
			"https://[::ffff:127.0.0.1]/repo",
			"https://[::ffff:7f00:1]/repo",
			"https://[fe80::1]/repo",
			"https://[fc00::1]/repo",
			"https://[fd12:3456::1]/repo",
		];
		for (const url of blocked) {
			assert.equal(normalizeAndValidatePluginSourceUrl(url).ok, false, url);
			assert.equal(parse({ repositories: [{ url }] }).ok, false, url);
		}
		assert.equal(normalizeAndValidatePluginSourceUrl("https://172.15.0.1/repo").ok, true);
		assert.equal(normalizeAndValidatePluginSourceUrl("https://172.32.0.1/repo").ok, true);
	});

	it("rejects duplicate URLs (including shorthand vs full URL)", () => {
		const res = parse({
			repositories: [
				{ url: "acme/plugins" },
				{ url: "https://github.com/acme/plugins/" },
			],
		});
		assert.equal(res.ok, false);
		if (!res.ok) assert.match(res.error, /duplicate/i);
	});

	it("rejects more than 20 repositories", () => {
		const repositories = Array.from({ length: MAX_PLUGIN_SOURCES + 1 }, (_, i) => ({
			url: `https://github.com/acme/repo-${i}`,
		}));
		const res = parse({ repositories });
		assert.equal(res.ok, false);
		if (!res.ok) assert.match(res.error, /at most 20/);
	});

	it("rejects malformed shapes and field types", () => {
		assert.equal(parse("bad").ok, false);
		assert.equal(parse({ repositories: "bad" }).ok, false);
		assert.equal(parse({ repositories: [null] }).ok, false);
		assert.equal(parse({ repositories: [{ url: 123 }] }).ok, false);
		assert.equal(parse({ repositories: [{ url: "acme/repo", label: 123 }] }).ok, false);
		assert.equal(parse({ repositories: [{ url: "acme/repo", enabled: "yes" }] }).ok, false);
		assert.equal(parse({ repositories: [{ url: "acme/repo", id: 99 }] }).ok, false);
	});
});

describe("PUT /api/settings/pluginSources", () => {
	it("persists repositories, preserves [], and deletes pluginSources on {} reset", async () => {
		writeSettings({ version: 1, general: { notes: false } });

		const saveRes = await putPluginSources({
			repositories: [{ url: "acme/plugins", label: "Acme Plugins" }],
		});
		assert.equal(saveRes.status, 200);
		assert.deepEqual(readSettings()?.pluginSources, {
			repositories: [
				{
					id: "github-com-acme-plugins",
					url: "https://github.com/acme/plugins",
					label: "Acme Plugins",
					enabled: true,
				},
			],
		});

		const emptyRes = await putPluginSources({ repositories: [] });
		assert.equal(emptyRes.status, 200);
		assert.deepEqual(readSettings()?.pluginSources, { repositories: [] });
		assert.deepEqual(resolveSettings(readSettings()).pluginSources.repositories, []);

		const resetRes = await putPluginSources({});
		assert.equal(resetRes.status, 200);
		const afterReset = readSettings();
		assert.ok(afterReset);
		assert.equal("pluginSources" in afterReset, false);
		assert.deepEqual(afterReset.general, { notes: false });
		assert.deepEqual(resolveSettings(afterReset).pluginSources.repositories, DEFAULT_PLUGIN_SOURCES);

		const badRes = await putPluginSources({ repositories: [{ url: "http://localhost:8080/repo" }] });
		assert.equal(badRes.status, 400);
		assert.equal("pluginSources" in (readSettings() ?? {}), false);
	});
});
