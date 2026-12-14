/** Static feature manifest: what the app exposes, read from source so the
 * snapshot fails when a feature disappears. Shared by the snapshot test and
 * the API sweep. No build needed. */
import fs from "node:fs";
import path from "node:path";

export const ROOT = path.resolve(import.meta.dirname, "../..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

/** Routes from src/http/routes.ts, with each module's exported verbs. */
export function apiRoutes() {
	const out = [];
	for (const [, pattern, file] of read("src/http/routes.ts").matchAll(/route\("([^"]+)",\s*\(\)\s*=>\s*import\("\.\.\/\.\.\/([^"]+)"\)/g)) {
		const source = read(file);
		const methods = METHODS.filter((m) =>
			new RegExp(`export\\s+(async\\s+)?(function\\s+${m}\\b|const\\s+${m}\\b)|export\\s*\\{[^}]*\\b${m}\\b`).test(source),
		);
		out.push({ pattern, methods });
	}
	return out.sort((a, b) => a.pattern.localeCompare(b.pattern));
}

/** Router paths from client/router.tsx (createRoute `path:` values). */
export function routerPaths() {
	return [...read("client/router.tsx").matchAll(/path:\s*"([^"]+)"/g)].map((m) => m[1]).sort();
}

/** Built-in settings sections (the SECTIONS table) plus the plugin sections. */
export function settingsSections() {
	const source = read("components/settings/settings-dialog.tsx");
	const table = source.match(/const SECTIONS = \[([\s\S]*?)\] as const/)?.[1] ?? "";
	const builtIn = [...table.matchAll(/id:\s*"([^"]+)"/g)].map((m) => m[1]);
	const extra = [...source.matchAll(/\{\s*id:\s*"(core-plugins|plugins)"/g)].map((m) => m[1]);
	return [...builtIn, ...extra].sort();
}

export const corePluginIds = () => JSON.parse(read("core-plugins.json")).slice().sort();

/** Channels electron code registers, sends, and exposes through the preload. */
export function ipcSurface() {
	const files = fs.readdirSync(path.join(ROOT, "electron")).filter((f) => f.endsWith(".cjs"));
	const grab = (re, source) => [...source.matchAll(re)].map((m) => m[1]);
	const surface = {
		handled: new Set(),
		listened: new Set(),
		sent: new Set(),
		invoked: new Set(),
		emitted: new Set(),
		subscribed: new Set(),
	};
	let preload = "";
	for (const file of files) {
		const source = read(`electron/${file}`);
		if (file === "preload.cjs") {
			preload = source;
			grab(/ipcRenderer\.invoke\(\s*"([^"]+)"/g, source).forEach((c) => surface.invoked.add(c));
			grab(/ipcRenderer\.send\(\s*"([^"]+)"/g, source).forEach((c) => surface.emitted.add(c));
			grab(/ipcRenderer\.on\(\s*"([^"]+)"/g, source).forEach((c) => surface.subscribed.add(c));
			continue;
		}
		grab(/ipcMain\.(?:handle|handleOnce)\(\s*"([^"]+)"/g, source).forEach((c) => surface.handled.add(c));
		grab(/ipcMain\.(?:on|once)\(\s*"([^"]+)"/g, source).forEach((c) => surface.listened.add(c));
		grab(/webContents\.send\(\s*"([^"]+)"/g, source).forEach((c) => surface.sent.add(c));
	}
	const exposed = preload.match(/exposeInMainWorld\("lh",\s*\{([\s\S]*)\}\);?\s*$/)?.[1] ?? "";
	const keys = [...exposed.matchAll(/^\t+([A-Za-z]+):/gm)].map((m) => m[1]);
	return { ...Object.fromEntries(Object.entries(surface).map(([k, v]) => [k, [...v].sort()])), preloadApi: [...new Set(keys)].sort() };
}

export function manifest() {
	return {
		routerPaths: routerPaths(),
		apiRoutes: apiRoutes().map((r) => `${r.pattern} [${r.methods.join(",")}]`),
		settingsSections: settingsSections(),
		corePlugins: corePluginIds(),
		preloadApi: ipcSurface().preloadApi,
	};
}
