import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("Just Learn Things app identity", () => {
	it("package.json carries the fork's name", () => {
		const pkg = JSON.parse(read("package.json"));
		assert.equal(pkg.name, "justlearnthings");
		assert.equal(pkg.desktopName, "justlearnthings.desktop");
	});

	it("electron-builder uses the fork's app ID and product name and never publishes", () => {
		const cfg = read("electron-builder.yml");
		assert.match(cfg, /^appId: com\.justlearnthings\.app$/m);
		assert.match(cfg, /^productName: Just Learn Things$/m);
		assert.doesNotMatch(cfg, /^publish:/m);
		assert.doesNotMatch(cfg, /amosblomqvist/);
	});

	it("the Electron shell names its own data folder and has no update checks", () => {
		const main = read("electron/main.cjs");
		assert.match(main, /const PRODUCT_NAME = "Just Learn Things";/);
		assert.doesNotMatch(main, /Check for Updates/);
		const setup = main.slice(main.indexOf("function setupAutoUpdater()"));
		const body = setup.slice(0, setup.indexOf("\n}\n"));
		assert.doesNotMatch(body, /require\("electron-updater"\)/);
		assert.match(body, /reportUpdateStatus\("disabled"\)/);
	});
});
