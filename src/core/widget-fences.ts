/**
 * The ```widget-spec fence parser, shared by server and client (pure).
 *
 * A widget fence opens on a line of three or more backticks followed by
 * `widget-spec` and closes on a line of at least as many backticks; both may
 * be indented up to three spaces. Fence lines inside another fenced block are
 * that block's content. CRLF input is read as LF.
 *
 * INDEX LAW: `index` is the 0-based ordinal among widget fences (closed or
 * not). For a message it counts across every learner-facing text (text blocks
 * and send_to_user messages) in content order — use messageWidgetFences, since
 * a per-text parse restarts at 0. A fence never spans two texts.
 */
import { userFacingTextOf } from "./native-messages.ts";

export interface WidgetFence {
	kind: "widget";
	index: number;
	/** The fence body without fence lines; partial while `closed` is false. */
	specText: string;
	closed: boolean;
}

export type WidgetSegment = { kind: "markdown"; text: string } | WidgetFence;

export function parseWidgetSegments(text: string): WidgetSegment[] {
	return walk(text).segments;
}

/** The text with each widget fence's ordinal stamped on its opener line. A
 * markdown renderer that parses block by block hands it back as that code
 * block's meta (widgetFenceIndex), so identical specs stay distinct. */
export function numberWidgetFences(text: string): string {
	const lines = text.split(/\r?\n/);
	walk(text).openers.forEach((line, index) => {
		lines[line] = `${lines[line]!.trimEnd()} lh-widget=${index}`;
	});
	return lines.join("\n");
}

/** The ordinal numberWidgetFences stamped, or null for any other meta. */
export function widgetFenceIndex(meta: string): number | null {
	const digits = /^lh-widget=(\d+)$/.exec(meta.trim())?.[1];
	return digits === undefined ? null : Number(digits);
}

function walk(text: string): { segments: WidgetSegment[]; openers: number[] } {
	const openers: number[] = [];
	const segments: WidgetSegment[] = [];
	let markdown: string[] = [];
	let widget: { indent: number; ticks: number; body: string[] } | null = null;
	let otherFence: string | null = null; // the enclosing ordinary fence's marker
	let index = 0;

	const flushMarkdown = () => {
		const block = markdown.join("\n");
		if (block.trim()) segments.push({ kind: "markdown", text: block });
		markdown = [];
	};
	const flushWidget = (closed: boolean) => {
		if (!widget) return;
		segments.push({ kind: "widget", index: index++, specText: widget.body.join("\n"), closed });
		widget = null;
	};

	for (const [lineNumber, line] of text.split(/\r?\n/).entries()) {
		const [, indent = "", marker = "", info = ""] = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
		const bare = marker !== "" && info.trim() === "";
		if (widget) {
			if (bare && marker[0] === "`" && marker.length >= widget.ticks) flushWidget(true);
			else widget.body.push(line.replace(new RegExp(`^ {0,${widget.indent}}`), ""));
		} else if (otherFence) {
			markdown.push(line);
			if (bare && marker.startsWith(otherFence)) otherFence = null;
		} else if (marker[0] === "`" && info.trim() === "widget-spec") {
			flushMarkdown();
			openers.push(lineNumber);
			widget = { indent: indent.length, ticks: marker.length, body: [] };
		} else {
			markdown.push(line);
			// A backtick in a backtick fence's info string makes it inline code, not a fence.
			if (marker && !(marker[0] === "`" && info.includes("`"))) otherFence = marker;
		}
	}
	flushWidget(false);
	flushMarkdown();
	return { segments, openers };
}

function widgetFences(text: string): WidgetFence[] {
	return parseWidgetSegments(text).filter((segment) => segment.kind === "widget");
}

export function closedWidgetFences(text: string): WidgetFence[] {
	return widgetFences(text).filter((fence) => fence.closed);
}

/** Every widget fence of one assistant message's content, indexed message-wide. */
export function messageWidgetFences(content: unknown): WidgetFence[] {
	return userFacingTextOf(content)
		.flatMap(widgetFences)
		.map((fence, index) => ({ ...fence, index }));
}
