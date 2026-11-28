// BRAND VALIDATOR (college brand wave, 2026-11-28): check every pack under
// brands/ (or the ids given) without generating anything — schema, folder
// name, logo present/safe/renderable, Google font names, hero file size.
//
//   npm run brand:validate                 (all packs)
//   npm run brand:validate -- northfield   (one pack)
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadBrand, ROOT } from "./generate.mjs";
import { renderPng } from "../icon-render.mjs";

/** Hero images above this size slow the first paint for every student. */
export const HERO_MAX_BYTES = 1024 * 1024;

/** Validate one pack; returns a list of problems (empty = valid). */
export function validatePack(id, root = ROOT) {
	try {
		const { logo, heroFile, dir } = loadBrand(id, root);
		const problems = [];
		try {
			renderPng(logo, 64);
		} catch (error) {
			problems.push(`brands/${id}/logo.svg does not render: ${error instanceof Error ? error.message : String(error)}`);
		}
		if (heroFile && statSync(path.join(dir, heroFile)).size > HERO_MAX_BYTES) {
			problems.push(`brands/${id}/${heroFile} is larger than ${HERO_MAX_BYTES / 1024} KB`);
		}
		return problems;
	} catch (error) {
		return [error instanceof Error ? error.message : String(error)];
	}
}

/** Every pack folder under brands/. */
export function listPacks(root = ROOT) {
	return readdirSync(path.join(root, "brands"), { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name)
		.sort();
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
	const ids = process.argv.slice(2).length > 0 ? process.argv.slice(2) : listPacks();
	let failed = 0;
	for (const id of ids) {
		const problems = validatePack(id);
		if (problems.length === 0) console.log(`ok    ${id}`);
		else {
			failed++;
			for (const problem of problems) console.error(`FAIL  ${id}: ${problem}`);
		}
	}
	if (failed > 0) process.exitCode = 1;
}
