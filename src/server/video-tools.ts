import { toolPaths } from "./own-tools.ts";

/** The video Python: the user's own when they chose one, else the runtime's video env. */
export function videoPython(): string {
	return toolPaths().videoPython;
}
