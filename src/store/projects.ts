import fs from "node:fs";
import { PATHS, PROJECTS_FILE } from "../../config.ts";
import { emptyProjects, parseProjects } from "../core/projects.ts";
import type { ProjectStore } from "../core/ports.ts";
import { emit } from "../core/events.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

/**
 * The project registry on disk: data/projects.json, replace-whole and
 * atomic. A missing file reads as the default project alone; an invalid or
 * newer file THROWS (core/projects.ts parseProjects) so no write can replace
 * what this build does not understand.
 */
export const projectStore: ProjectStore = {
	read() {
		let raw: string;
		try {
			raw = fs.readFileSync(/* turbopackIgnore: true */ PROJECTS_FILE, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyProjects();
			throw error;
		}
		return parseProjects(JSON.parse(raw));
	},
	write(state) {
		const valid = parseProjects(state);
		fs.mkdirSync(/* turbopackIgnore: true */ PATHS.data, { recursive: true });
		writeFileAtomicSync(PROJECTS_FILE, JSON.stringify(valid, null, "\t") + "\n");
		emit("projects-changed", {});
	},
};
