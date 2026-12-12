import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const PRUNED_RUNTIME_DEPS = [
	"@rive-app/react-webgl2",
	"@xyflow/react",
	"cmdk",
	"embla-carousel-react",
	"media-chrome",
	"nanoid",
	"next-themes",
	"tokenlens",
] as const;

function resolvePackageDir(pkgName: string, fromDir: string): string {
	let current = fromDir;
	while (true) {
		const candidate = path.join(current, "node_modules", ...pkgName.split("/"));
		if (fs.existsSync(path.join(candidate, "package.json"))) return candidate;
		if (path.resolve(current) === ROOT) break;
		const parent = path.dirname(current);
		if (parent === current) break;
		current = parent;
	}
	throw new Error(`Unable to resolve package "${pkgName}" from "${fromDir}"`);
}

function collectRuntimeClosure(roots: readonly string[]): string[] {
	const seenDirs = new Set<string>();
	const names = new Set<string>();
	const queue = roots.map((name) => ({ name, fromDir: ROOT }));

	while (queue.length > 0) {
		const item = queue.shift()!;
		const pkgDir = resolvePackageDir(item.name, item.fromDir);
		const visitKey = `${item.name}:${pkgDir}`;
		if (seenDirs.has(visitKey)) continue;
		seenDirs.add(visitKey);
		names.add(item.name);

		const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8")) as {
			dependencies?: Record<string, string>;
		};
		for (const dep of Object.keys(pkgJson.dependencies ?? {})) {
			queue.push({ name: dep, fromDir: pkgDir });
		}
	}

	return [...names].sort((a, b) => a.localeCompare(b));
}

describe("electron-builder ASAR dependency hygiene", () => {
	it("includes the full transitive runtime closure of electron-updater and jose in electron-builder.yml", () => {
		const actual = collectRuntimeClosure(["electron-updater", "jose"]);
		const yml = fs.readFileSync(path.join(ROOT, "electron-builder.yml"), "utf8");
		const listed = [...yml.matchAll(/^\s*-\s*node_modules\/(@[^/\s]+\/[^/\s*]+|[^/\s*]+)\/\*\*\/\*/gm)]
			.map((match) => match[1]!)
			.sort((a, b) => a.localeCompare(b));

		const missingFromYml = actual.filter((pkg) => !listed.includes(pkg));
		const extraInYml = listed.filter((pkg) => !actual.includes(pkg));

		assert.deepEqual(
			missingFromYml,
			[],
			`electron-builder.yml is missing transitive packages required by electron-updater/jose: ${missingFromYml.join(", ")}`,
		);
		assert.deepEqual(
			extraInYml,
			[],
			`electron-builder.yml contains unused node_modules entries outside the electron-updater/jose closure: ${extraInYml.join(", ")}`,
		);
	});

	it("keeps the 8 pruned unused packages out of package.json runtime dependencies", () => {
		const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
			dependencies?: Record<string, string>;
		};
		const runtimeDeps = pkgJson.dependencies ?? {};
		for (const pkg of PRUNED_RUNTIME_DEPS) {
			assert.equal(
				Object.prototype.hasOwnProperty.call(runtimeDeps, pkg),
				false,
				`Expected unused dependency "${pkg}" to stay removed from package.json dependencies`,
			);
		}
	});
});
