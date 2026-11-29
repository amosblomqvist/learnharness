/** Parse Wikipedia's "Outline of academic disciplines" wikitext into a
 *  tree. Section headings nest by level (== branch ==, === discipline ===,
 *  …), and bullet lists nest under the latest heading by star count. */

export type FieldNode = { name: string; children?: FieldNode[] };

const STOP_SECTIONS = new Set(["see also", "notes", "references", "further reading", "external links"]);
const DROP_PREFIX = /^(list|lists|outline|index|glossary|timeline) of\b/i;

function stripTemplates(text: string): string {
	let prev;
	do { prev = text; text = text.replace(/\{\{[^{}]*\}\}/g, ""); } while (text !== prev);
	return text;
}

export function cleanName(raw: string): string {
	let s = stripTemplates(raw);
	s = s.replace(/\[\[(?:File|Image|Category):[^\]]*\]\]/gi, "");
	// "[[Linear algebra]] ([[Vector space]])": a parenthetical that is only a
	// link is an alias, not part of the name.
	s = s.replace(/\s*\(\s*\[\[[^\]]*\]\]\s*\)/g, "");
	s = s.replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, "$2").replace(/\[\[([^\]]*)\]\]/g, "$1");
	s = s.replace(/\[https?:[^\s\]]+\s*([^\]]*)\]/g, "$1");
	s = s.replace(/'''?/g, "").replace(/<[^>]+>/g, "");
	s = s.replace(/\s*\([^()]*\boutline\b[^()]*\)/gi, "");
	s = s.replace(/\s+/g, " ").trim().replace(/[\s:;,–—-]+$/, "").trim();
	if (s && s[0] !== s[0]!.toUpperCase()) s = s[0]!.toUpperCase() + s.slice(1);
	return s;
}

type Mutable = { name: string; children: Mutable[] };

function add(parent: Mutable, name: string): Mutable {
	const existing = parent.children.find((c) => c.name.toLowerCase() === name.toLowerCase());
	if (existing) return existing;
	const node: Mutable = { name, children: [] };
	parent.children.push(node);
	return node;
}

const freeze = (n: Mutable): FieldNode => (n.children.length ? { name: n.name, children: n.children.map(freeze) } : { name: n.name });

export function parseOutline(wikitext: string): FieldNode[] {
	const text = wikitext
		.replace(/<!--[\s\S]*?-->/g, "")
		.replace(/<ref[^>]*\/>/g, "")
		.replace(/<ref[^>]*>[\s\S]*?<\/ref>/g, "");
	const root: Mutable = { name: "", children: [] };
	// stack[d] = the node at depth d (0 = branch). Headings set it; bullets extend it.
	let stack: Mutable[] = [];
	let headingDepth = -1;
	let stopped = false;
	for (const line of text.split("\n")) {
		const heading = /^(={2,6})\s*(.+?)\s*\1\s*$/.exec(line);
		if (heading) {
			const name = cleanName(heading[2]!);
			const depth = heading[1]!.length - 2;
			if (depth === 0) stopped = STOP_SECTIONS.has(name.toLowerCase());
			if (stopped || !name) { headingDepth = -1; continue; }
			const parent = depth === 0 ? root : stack[depth - 1];
			if (!parent) { headingDepth = -1; continue; }
			const node = add(parent, name);
			stack = [...stack.slice(0, depth), node];
			headingDepth = depth;
			continue;
		}
		if (stopped || headingDepth < 0) continue;
		const bullet = /^(\*+)\s*(.*)$/.exec(line);
		if (!bullet) continue;
		const name = cleanName(bullet[2]!);
		if (!name || DROP_PREFIX.test(name)) continue;
		const depth = headingDepth + bullet[1]!.length;
		const parent = stack[depth - 1] ?? stack[stack.length - 1];
		if (!parent) continue;
		const node = add(parent, name);
		stack = [...stack.slice(0, depth), node];
	}
	return root.children.map(freeze);
}

export function countEntries(tree: readonly FieldNode[]): number {
	return tree.reduce((n, node) => n + 1 + countEntries(node.children ?? []), 0);
}
