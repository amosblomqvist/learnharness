/** Field taxonomy helpers (pure, browser-safe). The taxonomy itself — a
 *  snapshot of Wikipedia's Outline of academic disciplines — is data the
 *  server loads; these functions flatten, display and edit it. */

export type FieldNode = { name: string; children?: FieldNode[] };

export interface FieldTaxonomy {
	source: string;
	license: string;
	attribution: string;
	revision: number | null;
	fetchedAt: string;
	/** Layers that group disciplines without being one (skipped for display). */
	groupingLayers: string[];
	tree: FieldNode[];
}

export type FieldEntry = { id: number; path: string[] };

export const pathKey = (path: readonly string[]) => path.join(" / ");

/** Every entry, numbered in depth-first order from 1. */
export function flattenFields(tree: readonly FieldNode[]): FieldEntry[] {
	const out: FieldEntry[] = [];
	const walk = (nodes: readonly FieldNode[], prefix: string[]) => {
		for (const n of nodes) {
			const path = [...prefix, n.name];
			out.push({ id: out.length + 1, path });
			walk(n.children ?? [], path);
		}
	};
	walk(tree, []);
	return out;
}

/** The names the graph shows for a tagged path: the branch, then the
 *  first entry under it that is not a grouping layer (the discipline),
 *  then the next such entry (the subdiscipline). */
export function displayFieldPath(path: readonly string[], groupingLayers: readonly string[]): { branch: string; discipline: string; subdiscipline: string | null } {
	const grouping = new Set(groupingLayers.map((g) => g.toLowerCase()));
	const real = path.slice(1).filter((name) => !grouping.has(name.toLowerCase()));
	const branch = path[0] ?? "";
	return { branch, discipline: real[0] ?? branch, subdiscipline: real[1] ?? null };
}

/** The list as the model sees it: one entry per line, indented two
 *  spaces per level, each with its number. */
export function fieldPromptList(tree: readonly FieldNode[]): string {
	return flattenFields(tree).map((e) => `${"  ".repeat(e.path.length - 1)}${e.id} ${e.path.at(-1)}`).join("\n");
}

/** The editable outline: names only, two spaces per level. */
export function outlineText(tree: readonly FieldNode[]): string {
	return flattenFields(tree).map((e) => `${"  ".repeat(e.path.length - 1)}${e.path.at(-1)}`).join("\n");
}

export function parseOutlineText(text: string): { tree: FieldNode[] } | { error: string; line: number } {
	type M = { name: string; children: M[] };
	const root: M = { name: "", children: [] };
	const stack: M[] = [root];
	let count = 0;
	const lines = text.split(/\r?\n/);
	for (let i = 0; i < lines.length; i++) {
		const raw = lines[i]!;
		if (!raw.trim()) continue;
		if (/^\s*\t|\t/.test(raw.match(/^\s*/)![0])) return { error: "Use spaces, not tabs, to indent.", line: i + 1 };
		const indent = raw.match(/^ */)![0].length;
		if (indent % 2 !== 0) return { error: "Indent with two spaces per level.", line: i + 1 };
		const depth = indent / 2;
		if (depth > stack.length - 1) return { error: "This line is indented more than one level below the line above.", line: i + 1 };
		const name = raw.trim();
		stack.length = depth + 1;
		const parent = stack[depth]!;
		if (parent.children.some((c) => c.name.toLowerCase() === name.toLowerCase())) return { error: `"${name}" appears twice under the same parent.`, line: i + 1 };
		const node: M = { name, children: [] };
		parent.children.push(node);
		stack.push(node);
		count++;
	}
	if (count === 0) return { error: "The list is empty.", line: 1 };
	const freeze = (n: M): FieldNode => (n.children.length ? { name: n.name, children: n.children.map(freeze) } : { name: n.name });
	return { tree: root.children.map(freeze) };
}

/** True when `path` is an entry of the tree. */
export function hasFieldPath(tree: readonly FieldNode[], path: readonly string[]): boolean {
	let level: readonly FieldNode[] = tree;
	for (const name of path) {
		const next = level.find((n) => n.name === name);
		if (!next) return false;
		level = next.children ?? [];
	}
	return path.length > 0;
}
