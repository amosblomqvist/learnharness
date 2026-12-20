/** What a scene the writer made must satisfy before it can be drawn, and the small repairs that need no second try.
 *  The format is described in src/agent/prompts/story-writer.md. */
import type { StoryScene } from "./story.ts";

const ICONS = new Set(
	"user users server database page folder table lock key clock cloud web phone computer chip memory message queue box bin shield code search money gear stop ok warning".split(
		" ",
	),
);
const ACTIONS = ["show", "hide", "focus", "fail", "change", "send"];

/** The marks in a narration: `{name}` in front of a word. */
export const marksOf = (say: string): Set<string> => new Set([...say.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!));
/** Narration as plain text, without marks. */
export const plainSay = (say: string): string => say.replace(/\{\w+\}/g, "");

/** What would break the drawing. Text that is a little too long is fine: the parts shrink to fit.
 *  `stage` is the scene whose parts are on screen; a scene with its own parts replaces it. */
export function problems(scene: StoryScene, stage?: StoryScene): string[] {
	const bad: string[] = [];
	const can = new Set<string>();
	const numbers = new Map<string, number>();
	const arrows = new Set<string>();
	const is = (v: unknown, what: string) => typeof v === "string" || bad.push(what + " must be text");
	const parts = (scene.parts ?? stage?.parts) as any[] | undefined;
	is(scene.title, "title");
	is(scene.say, "say");
	const marks = marksOf(String(scene.say));
	if (!parts?.length) bad.push(stage ? "parts can't be empty" : "the first scene needs at least one part");
	if (scene.wait !== undefined && !(scene.wait >= 0)) bad.push("wait must be a number of seconds");
	// Names become ids in the drawing's markup, so nothing but a plain word may pass.
	const add = (name: unknown, target: string) => {
		if (typeof name !== "string" || !/^\w+$/.test(name)) bad.push("an id must be one plain word");
		else if (can.has(target)) bad.push(`the id ${name} is used twice`);
		can.add(target);
	};
	for (const p of parts ?? []) {
		add(p.id, p.id);
		const piece = (k: string) => add(k, `${p.id}.${k}`);
		try {
			if (p.kind === "table")
				p.rows.forEach((r: unknown[], i: number) => {
					piece("r" + i);
					if (r.length !== p.columns.length) bad.push(`row ${i} of ${p.id} needs ${p.columns.length} cells`);
					r.forEach((c, j) => {
						piece(`r${i}c${j}`);
						is(c, "a cell");
					});
				});
			else if (p.kind === "code")
				p.lines.forEach((l: unknown, i: number) => {
					piece("l" + i);
					is(l, "a code line");
				});
			else if (p.kind === "steps")
				p.items.forEach((s: unknown, i: number) => {
					piece("i" + i);
					is(s, "a step");
				});
			else if (p.kind === "bars")
				p.items.forEach((b: any, i: number) => {
					piece("i" + i);
					numbers.set(`${p.id}.i${i}`, Infinity);
					is(b.label, "a label");
					if (!(b.value >= 0)) bad.push("a bar needs a number");
				});
			else if (p.kind === "pair")
				for (const side of ["left", "right"]) {
					piece(side);
					is(p[side].title, "a title");
					p[side].points.forEach((s: unknown) => is(s, "a point"));
				}
			else if (p.kind === "flow") {
				const ids = p.nodes.map((n: any) => {
					piece(n.id);
					is(n.text, "a node");
					return n.id;
				});
				for (const l of p.links ?? []) {
					if (!ids.includes(l[0]) || !ids.includes(l[1])) bad.push(`link ${l} goes nowhere`);
					else arrows.add(`${p.id}.${l[0]} ${p.id}.${l[1]}`).add(`${p.id}.${l[1]} ${p.id}.${l[0]}`);
				}
				// A picture we don't have is left out; the name still says what it is.
				for (const n of p.nodes) if (!ICONS.has(n.icon)) delete n.icon;
			} else if (p.kind === "tree")
				p.levels.forEach((l: any) => {
					piece(l.id);
					if (p.levels.length >= 5) bad.push(`${p.id} has too many levels`);
					l.items.forEach((s: unknown) => is(s, "a box"));
					if (l.items[l.on] === undefined) bad.push(`"on" of ${l.id} must be the position of a box`);
				});
			else if (p.kind === "count") {
				is(p.label, "a label");
				numbers.set(p.id, p.of ?? Infinity);
				if (!(p.value >= 0)) bad.push("a count needs a number");
				if (p.of !== undefined && !(p.of >= p.value)) bad.push(`"of" must be at least "value"`);
			} else bad.push(`there is no part called ${p.kind}`);
		} catch {
			bad.push(`part ${p?.id} is not complete`);
		}
	}
	for (const m of scene.moves ?? []) {
		if (!marks.has(m[0])) bad.push(`move ${m}: no word is marked ${m[0]}`);
		if (!ACTIONS.includes(m[1])) bad.push(`move ${m}: there is no action ${m[1]}`);
		if (!can.has(m[2])) bad.push(`move ${m}: there is no target ${m[2]}`);
		if (m[1] === "send" && !arrows.has(`${m[2]} ${m[3]}`)) bad.push(`move ${m}: no arrow joins ${m[2]} and ${m[3]}`);
		const limit = numbers.get(m[2]);
		if (m[1] === "change" && limit !== undefined) {
			if (typeof m[3] !== "number" || !(m[3] >= 0 && m[3] <= limit))
				bad.push(`move ${m}: ${m[2]} needs a number${limit < Infinity ? " up to " + limit : ""}`);
		} else if (m[1] === "change" && (typeof m[3] !== "string" || !/\.(r\d+c\d+|l\d+|i\d+)$|^[^.]+\.(?!left$|right$|r\d+$)\w+$/.test(m[2])))
			bad.push(`move ${m}: change needs one piece of text and its new value`);
	}
	return bad;
}

/** A move that can't work is left out: the piece it was about is then simply there from the start. */
export function dropBadMoves(scene: StoryScene, stage?: StoryScene): void {
	scene.moves = (scene.moves ?? []).filter((m) => !problems({ ...scene, moves: [m] }, stage).some((b) => b.startsWith("move ")));
}

/** Small things that need no second try. */
export function tidy(scene: StoryScene, stage?: StoryScene): StoryScene {
	// "{key} row" means "{key}row"
	scene.say = String(scene.say).replace(/\{(\w+)\}\s+/g, "{$1}");
	scene.moves ??= [];
	if (scene.wait) scene.wait = Math.min(8, Math.max(3, scene.wait));
	// The same stage again is no new stage: drawing it again would lose everything that happened on it.
	// The names alone don't tell: a new stage often calls its parts "f" and "t" again.
	const shape = (p: any) => [
		p.kind,
		p.id,
		p.columns,
		...(p.nodes ?? p.levels ?? []).map((n: any) => n.id + (n.text ?? "")),
		p.rows?.map((r: unknown[]) => r[0]),
		p.lines,
		p.items?.map((i: any) => i.label ?? i),
		p.left?.title,
		p.right?.title,
		p.label,
	];
	const ids = (s: StoryScene) => JSON.stringify((s.parts ?? []).map(shape));
	if (stage && scene.parts && (!scene.parts.length || ids(scene) === ids(stage))) delete scene.parts;
	if (!scene.parts) delete scene.hidden;
	else {
		const parts = scene.parts;
		const text = JSON.stringify(parts);
		const real = (x: unknown) =>
			typeof x === "string" &&
			x
				.split(".")
				.every((k, n) => (n ? /^(r\d+(c\d+)?|l\d+|i\d+|left|right)$/.test(k) || text.includes(`"${k}"`) : parts.some((p) => p.id === k)));
		scene.hidden = (Array.isArray(scene.hidden) ? scene.hidden : []).filter(real);
	}
	return scene;
}

/** Parse, tidy and check one line from the writer. Throws with the reasons when it can't be drawn. */
export function checkScene(raw: string, stage?: StoryScene): { scene: StoryScene; bad: string[] } {
	let scene: StoryScene;
	try {
		scene = tidy(JSON.parse(raw) as StoryScene, stage);
	} catch {
		return { scene: {} as StoryScene, bad: ["it is not valid JSON"] };
	}
	const bad = problems(scene, stage);
	// One or two bad moves are left out. A scene that would lose all its moves is written again.
	if (bad.length && bad.every((b) => b.startsWith("move ")) && scene.moves.some((m) => !problems({ ...scene, moves: [m] }, stage).length)) {
		dropBadMoves(scene, stage);
		return { scene, bad: problems(scene, stage) };
	}
	return { scene, bad };
}
