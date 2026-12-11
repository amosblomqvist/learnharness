import fs from "node:fs";
import * as path from "node:path";
import { PLUGIN_PAGES_FILE } from "../../config.ts";
import { emptyPluginPageFile, parsePluginPageFile, type PluginPageRecord } from "../core/plugin-pages.ts";
import type { PluginPageStore } from "../core/ports.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

/** Host metadata store: one JSON file, strict on read, atomic on write. */
export function createPluginPageStore(file: string): PluginPageStore {
	return {
		read(): PluginPageRecord[] {
			let raw: string;
			try {
				raw = fs.readFileSync(/* turbopackIgnore: true */ file, "utf8");
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyPluginPageFile().pages;
				throw error;
			}
			let parsed: unknown;
			try {
				parsed = JSON.parse(raw);
			} catch (error) {
				throw new Error("Could not read plugin pages. Their data is invalid or newer than this app.", { cause: error });
			}
			return parsePluginPageFile(parsed).pages;
		},
		write(pages: readonly PluginPageRecord[]): void {
			const body = parsePluginPageFile({ version: 1, pages });
			fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(file), { recursive: true });
			writeFileAtomicSync(file, `${JSON.stringify(body, null, "\t")}\n`);
		},
	};
}

export const pluginPageStore = createPluginPageStore(PLUGIN_PAGES_FILE);
