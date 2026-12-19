// The one part that is an agent: Opus plans a story and writes its scenes as data, one JSON line each. No tools.
// Sonnet repairs a broken scene: it answers in seconds, and only the form is wrong, not the story.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const icons = new Set([...readFileSync(join(import.meta.dirname, "../icons.js"), "utf8").matchAll(/^\t(\w+):/gm)].map((m) => m[1]));
const contract = readFileSync(join(import.meta.dirname, "../contract.md"), "utf8") + `
Write the keys of a scene in this order: title, say, parts, moves.
`;

// Claude takes about a second to start, so two are always started ahead: one for the next question, one for a repair.
const writer = process.env.MODEL ?? "opus", fixer = "sonnet";
const start = (model) => {
	const p = spawn("claude", ["-p", "--model", model, "--system-prompt", contract, "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence",
		"--input-format", "stream-json", "--output-format", "stream-json", "--include-partial-messages", "--verbose"], { cwd: tmpdir(), stdio: ["pipe", "pipe", "ignore"] });
	p.on("error", () => {});
	p.stdin.on("error", () => {});
	return p;
};
const spares = { [writer]: start(writer), [fixer]: start(fixer) };
let filling;

export async function* ask(question, model = writer) {
	const p = spares[model]?.exitCode === null ? spares[model] : start(model);
	delete spares[model];
	// Starting one takes a lot of the processor, so it waits until the first scene is spoken.
	clearTimeout(filling);
	filling = setTimeout(() => { for (const m of [writer, fixer]) spares[m] ??= start(m); }, 5000);
	p.stdin.end(JSON.stringify({ type: "user", message: { role: "user", content: question } }) + "\n");
	let buffer = "";
	try {
		for await (const chunk of p.stdout) {
			buffer += chunk;
			let i;
			while ((i = buffer.indexOf("\n")) >= 0) {
				const o = JSON.parse(buffer.slice(0, i));
				buffer = buffer.slice(i + 1);
				if (o.event?.delta?.text) yield o.event.delta.text;
				if (o.type === "result" && o.is_error) throw Error(o.result ?? "The model did not answer");
			}
		}
	} finally {
		p.kill();
	}
}

export const stop = () => (clearTimeout(filling), Object.values(spares).forEach((p) => p.kill()));

// What would break the drawing. Text that is a little too long is fine: the parts shrink to fit.
export function problems(scene) {
	const bad = [], is = (v, what) => typeof v === "string" || bad.push(what + " must be text"), can = new Set();
	is(scene.title, "title");
	is(scene.say, "say");
	const marks = new Set([...String(scene.say).matchAll(/\{(\w+)\}/g)].map((m) => m[1]));
	if (!scene.parts?.length) bad.push("a scene needs at least one part");
	for (const p of scene.parts ?? []) {
		can.add(p.id);
		const piece = (k) => can.add(`${p.id}.${k}`);
		try {
			if (p.kind === "table") p.rows.forEach((r, i) => (piece("r" + i), r.length === p.columns.length || bad.push(`row ${i} of ${p.id} needs ${p.columns.length} cells`), r.forEach((c, j) => (piece(`r${i}c${j}`), is(c, "a cell")))));
			else if (p.kind === "code") p.lines.forEach((l, i) => (piece("l" + i), is(l, "a code line")));
			else if (p.kind === "steps") p.items.forEach((s, i) => (piece("i" + i), is(s, "a step")));
			else if (p.kind === "bars") p.items.forEach((b, i) => (piece("i" + i), is(b.label, "a label"), b.value >= 0 || bad.push("a bar needs a number")));
			else if (p.kind === "pair") for (const side of ["left", "right"]) piece(side), is(p[side].title, "a title"), p[side].points.forEach((s) => is(s, "a point"));
			else if (p.kind === "flow") {
				const ids = p.nodes.map((n) => (piece(n.id), is(n.text, "a node"), n.id));
				for (const l of p.links ?? []) if (!ids.includes(l[0]) || !ids.includes(l[1])) bad.push(`link ${l} goes nowhere`);
				// A picture we don't have is left out; the name still says what it is.
				for (const n of p.nodes) if (!icons.has(n.icon)) delete n.icon;
			} else if (p.kind === "tree") p.levels.forEach((l) => (piece(l.id), p.levels.length < 5 || bad.push(`${p.id} has too many levels`), l.items.forEach((s) => is(s, "a box")), l.items[l.on] !== undefined || bad.push(`"on" of ${l.id} must be the position of a box`)));
			else if (p.kind === "count") is(p.label, "a label"), p.value >= 0 || bad.push("a count needs a number"), p.of === undefined || p.of >= p.value || bad.push(`"of" must be at least "value"`);
			else bad.push(`there is no part called ${p.kind}`);
		} catch {
			bad.push(`part ${p.id} is not complete`);
		}
	}
	for (const m of scene.moves ?? []) {
		if (!marks.has(m[0])) bad.push(`move ${m}: no word is marked ${m[0]}`);
		if (!["show", "hide", "focus", "fail", "change"].includes(m[1])) bad.push(`move ${m}: there is no action ${m[1]}`);
		if (!can.has(m[2])) bad.push(`move ${m}: there is no target ${m[2]}`);
		if (m[1] === "change" && (typeof m[3] !== "string" || !/\.(r\d+c\d+|l\d+|i\d+)$|^[^.]+\.(?!left$|right$|r\d+$)\w+$/.test(m[2]))) bad.push(`move ${m}: change needs one piece of text and its new value`);
	}
	return bad;
}

// A move that can't work is left out: the piece it was about is then simply there from the start.
export function dropBadMoves(scene) {
	scene.moves = (scene.moves ?? []).filter((m) => !problems({ ...scene, moves: [m] }).some((b) => b.startsWith("move ")));
}

// Anything else that is broken is written again, only that scene.
export async function repair(topic, line, bad) {
	let text = "";
	for await (const t of ask(`This is one scene of a story about: ${topic}\n\n${line}\n\nIt cannot be drawn: ${bad.join("; ")}.\nOutput only this one scene, corrected, as one JSON line. Keep its narration.`, fixer)) text += t;
	const scene = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
	dropBadMoves(scene);
	const left = problems(scene);
	if (left.length) throw Error(left.join("; "));
	return scene;
}
