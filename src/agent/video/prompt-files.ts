import * as fs from "node:fs";
import * as path from "node:path";
import { ROOT } from "../../../config.ts";
import type { VideoKind } from "../../core/videos.ts";

/** The video prompts: one file per role (writer.md, coder.md). Everything from the shorts-only heading to the end of
 *  a file is for shorts; full videos get only the text above it. */

const PROMPTS = path.join(/* turbopackIgnore: true */ ROOT, "src", "agent", "video", "prompts");
export const SHORTS_ONLY = "# Shorts only: this video is a vertical short";

/** A prompt file without its leading <!-- note -->. */
export const readPrompt = (name: string): string => fs.readFileSync(path.join(PROMPTS, name), "utf8").replace(/^<!--[\s\S]*?-->\n/, "");

/** The prompt a video of this kind gets: the whole file for a short, the part before the shorts-only heading otherwise. */
export function promptFor(name: string, kind: VideoKind): string {
	const text = readPrompt(name);
	const at = text.indexOf(SHORTS_ONLY);
	return kind === "short" || at < 0 ? text.trimEnd() : text.slice(0, at).trimEnd();
}
