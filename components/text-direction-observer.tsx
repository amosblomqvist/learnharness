"use client";

import { useLayoutEffect } from "react";
import { rtlDir, textDirection, type TextDirection } from "./text-direction";

/**
 * Sets `dir` on learner and session text outside markdown (titles, names,
 * answers, inputs) from one place, so components need no direction code of
 * their own and new ones are covered without a change.
 */

const RTL_LETTER = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/;
/** Marked elsewhere or never: rendered markdown (rehypeTextDirection), code,
 *  diagrams, and CodeMirror, which repaints when its DOM changes. */
const SKIP = ".lh-prose:not(.whitespace-pre-wrap), pre, svg.pele, .cm-editor";
/** Text that reads as one line but renders as several nodes: file chips
 *  inside a message, the quotes around an answer, "name — statement". */
const BLOCK = '.lh-prose.whitespace-pre-wrap, [data-preview-line], [data-testid="answered-other"] > span, [data-testid^="graph-context-prop-"]';
const DRAFT = "[contenteditable][data-empty]";
const INPUT = 'input:not([type]), input[type="text"], input[type="search"]';
const QUESTION_CARD = '[data-question-layout], [data-testid="dismissed-question-card"]';

const owned = new WeakSet<Element>();

function setDirection(el: Element, dir: TextDirection | undefined) {
	// SVG text has no `dir`; `direction` is its presentation attribute.
	const name = el.localName === "text" ? "direction" : "dir";
	const current = el.getAttribute(name);
	if (current === (dir ?? null)) return;
	if (current !== null && !owned.has(el)) return; // the component chose its own
	if (dir) { owned.add(el); el.setAttribute(name, dir); }
	else el.removeAttribute(name);
}

function textNodes(root: Node): Text[] {
	if (root.nodeType === 3) return [root as Text];
	const walker = root.ownerDocument!.createTreeWalker(root, 4 /* SHOW_TEXT */);
	const found: Text[] = [];
	while (walker.nextNode()) found.push(walker.currentNode as Text);
	return found;
}

/** What votes: the words, not the code and formulas between them. */
const prose = (el: Element | null) => el
	? textNodes(el).filter((node) => !node.parentElement?.closest("code, pre, .katex")).map((node) => node.data).join("")
	: "";

/** One direction for a question's whole option list, from the question and
 *  its options: a formula-only row still sits on a Persian question's side. */
function markOptions(card: Element) {
	const list = card.querySelector("[data-question-options] > *")
		?? card.querySelector("[data-answered-option-label]")?.parentElement?.parentElement;
	if (list) setDirection(list, rtlDir([card.querySelector(".lh-prose"), ...list.querySelectorAll(".lh-prose")].map(prose).join(" ")));
}

/** Re-reads direction for elements whose text changed and for added subtrees. */
export function markTextDirection(changed: Iterable<Element>, added: Iterable<Node> = []) {
	const touched = new Set(changed);
	for (const root of added) {
		for (const node of textNodes(root)) if (node.parentElement && RTL_LETTER.test(node.data)) touched.add(node.parentElement);
		if (root.nodeType !== 1) continue;
		const el = root as Element;
		for (const field of [el, ...el.querySelectorAll(`${INPUT}, ${DRAFT}`)]) if (field.matches(`${INPUT}, ${DRAFT}`)) touched.add(field);
	}
	const cards = new Set<Element>();
	for (const el of touched) {
		const draft = el.closest(DRAFT);
		const block = el.closest(BLOCK);
		if (el.matches(INPUT)) setDirection(el, rtlDir((el as HTMLInputElement).value));
		// Explicit either way: an English answer inside a Persian question's list stays left-to-right.
		else if (draft) setDirection(draft, textDirection(draft.textContent ?? ""));
		else if (block) setDirection(block, rtlDir(prose(block)));
		// A label is an element holding one string. Interface copy with a name
		// in it is several text nodes, and keeps the interface's direction.
		else if (!el.closest(SKIP)) setDirection(el, el.childNodes.length === 1 && el.firstChild!.nodeType === 3 ? rtlDir(el.textContent) : undefined);
		const card = el.closest(QUESTION_CARD);
		if (card) cards.add(card);
	}
	for (const card of cards) markOptions(card);
}

export function TextDirectionObserver() {
	useLayoutEffect(() => {
		markTextDirection([], [document.body]);
		const observer = new MutationObserver((records) => {
			const changed = new Set<Element>();
			const added = new Set<Node>();
			for (const { type, target, addedNodes } of records) {
				const el = type === "characterData" ? target.parentElement : target as Element;
				if (el?.isConnected) changed.add(el);
				for (const node of addedNodes) if (node.isConnected) added.add(node);
			}
			markTextDirection(changed, added);
		});
		// React mirrors a controlled input's text to its value attribute.
		observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["value"] });
		return () => observer.disconnect();
	}, []);
	return null;
}
