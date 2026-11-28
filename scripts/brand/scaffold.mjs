// BRAND SCAFFOLD (college brand wave, 2026-11-28): start a new college pack
// from the base "study" pack. Fills id, college and greeting; domain stays
// null until you set the real one. Edit brands/<id>/brand.json + logo.svg,
// then `npm run brand:validate -- <id>`.
//
//   npm run brand:new -- <id> "<College name>"
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULT_BRAND_ID, parseBrand } from "../../src/core/brand.ts";
import { ROOT } from "./generate.mjs";

/** Create brands/<id>/ from the base pack; returns the new folder. */
export function scaffoldPack(id, college, root = ROOT) {
	const target = path.join(root, "brands", id);
	if (existsSync(target)) throw new Error(`brands/${id}/ already exists`);
	const base = JSON.parse(readFileSync(path.join(root, "brands", DEFAULT_BRAND_ID, "brand.json"), "utf8"));
	const next = { ...base, id, college, domain: null, greeting: `Welcome to Study, ${college}` };
	const parsed = parseBrand(next);
	if (!parsed.ok) throw new Error(parsed.error);
	cpSync(path.join(root, "brands", DEFAULT_BRAND_ID), target, { recursive: true });
	writeFileSync(path.join(target, "brand.json"), `${JSON.stringify(next, null, "\t")}\n`);
	return target;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
	const [id, college] = process.argv.slice(2);
	if (!id || !college) {
		console.error('usage: npm run brand:new -- <id> "<College name>"');
		process.exitCode = 1;
	} else {
		try {
			const dir = scaffoldPack(id, college);
			console.log(`[brand] created ${path.relative(ROOT, dir)} — edit brand.json (colors, fonts, domain) and logo.svg, then run: npm run brand:validate -- ${id}`);
		} catch (error) {
			console.error(`[brand] ${error instanceof Error ? error.message : String(error)}`);
			process.exitCode = 1;
		}
	}
}
