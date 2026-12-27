import { fromMarkdown } from "mdast-util-from-markdown";
import { parseHTML } from "linkedom";
import { COMMUNITY_README_IMAGE_COUNT, communityReadmeImagePath, type CommunityReadmeSource } from "../core/community-catalog.ts";

type MarkdownNode = { type: string; value?: string; url?: string; identifier?: string; children?: MarkdownNode[] };

/** Extract actual Markdown image nodes and static HTML img references, not
 * example fences, inline code, comments, srcsets or arbitrary textual paths.
 * Both parsers are existing direct dependencies and do not execute HTML.
 * The frontend additionally intersects this list with its sanitized render. */
export function communityReadmeReferences(repository: string, source: CommunityReadmeSource, markdown: string): string[] {
	const nodes: MarkdownNode[] = [], pending: MarkdownNode[] = [fromMarkdown(markdown)];
	while (pending.length) {
		const node = pending.pop()!;
		nodes.push(node);
		if (node.children) for (let i = node.children.length - 1; i >= 0; i--) pending.push(node.children[i]!);
	}
	const definitions = new Map<string, string>();
	for (const node of nodes) if (node.type === "definition" && node.identifier && node.url && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
	const paths = new Set<string>();
	function add(value: string | undefined) {
		if (!value || paths.size >= COMMUNITY_README_IMAGE_COUNT) return;
		const path = communityReadmeImagePath(repository, source, value);
		if (path) paths.add(path);
	}
	for (const node of nodes) {
		if (paths.size >= COMMUNITY_README_IMAGE_COUNT) break;
		if (node.type === "image") add(node.url);
		else if (node.type === "imageReference" && node.identifier) add(definitions.get(node.identifier));
		else if (node.type === "html" && node.value) {
			const { document } = parseHTML(node.value);
			for (const image of document.querySelectorAll("img")) {
				if (!image.closest("script,style,iframe,object,embed,svg,math,form,template")) add(image.getAttribute("src") ?? undefined);
			}
		}
	}
	return [...paths];
}
