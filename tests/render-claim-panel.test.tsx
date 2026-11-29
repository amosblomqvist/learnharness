import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ClaimPanel } from "../components/graph/claim-panel.tsx";
import { buildGraphModel } from "../components/graph/graph-model.ts";

(globalThis as Record<string, unknown>).React = React;

const prop = (id: string, statement = `Statement ${id}`) => ({ id, name: id, statement, aliases: [], createdAt: "", provenance: [] });
const chain = (id: string, premises: string[], conclusion: string) => ({ id, premises, conclusion, provenance: [], createdAt: "" });
const model = buildGraphModel({
	propositions: [prop("a"), prop("b"), prop("c"), prop("d", "The gradient $\\nabla f$ points uphill"), prop("e"), prop("n")],
	chains: [chain("x1", ["a"], "d"), chain("x2", ["b", "c"], "d"), chain("x3", ["d"], "e")],
	sessions: { s1: "Gradient descent", s2: "Hash tables" },
	fileSources: { src_1: "/notes/algebra.md" },
	nodeSessions: { a: ["s1"], b: ["s2"], c: ["s1"], d: ["s1"], e: ["s1"], n: ["src_1"] },
});

const render = (id: string) => {
	const html = renderToStaticMarkup(
		<InteractionLayersProvider>
			<ClaimPanel model={model} id={id} onOpen={() => {}} onClose={() => {}} onDeleted={() => {}} onPractice={() => {}} />
		</InteractionLayersProvider>,
	);
	return parseHTML(`<html><body>${html}</body></html>`).document;
};

test("sections, joint premises with a rule and no 'and', math, and actions", () => {
	const doc = render("d");
	assert.equal(doc.querySelector('[data-testid="claim-path"]')!.textContent, "Gradient descent");
	assert.ok(doc.querySelector(".katex"), "the statement renders math");
	const follows = doc.querySelector('[data-testid="claim-follows"]')!;
	assert.equal(follows.querySelector("p")!.textContent, "Follows from");
	const joint = follows.querySelector('[data-testid="claim-joint"]')!;
	assert.equal(joint.querySelectorAll("button").length, 2);
	assert.match(joint.className, /border-l/);
	assert.ok(!/\band\b/i.test(follows.textContent!.replace(/Statement [a-z]/g, "")), "no 'and' between joint premises");
	assert.ok(doc.querySelector('[data-testid="claim-leads"] [data-testid="claim-row-e"]'));
	assert.match(doc.querySelector('[data-testid="claim-row-b"]')!.textContent!, /Hash tables$/, "a premise from another group shows its group");
	assert.doesNotMatch(doc.querySelector('[data-testid="claim-row-c"]')!.textContent!, /Gradient descent/);
	assert.equal(doc.querySelector('[data-testid="claim-source"] a')!.getAttribute("href"), "/chat/s1");
	const labels = [...doc.querySelectorAll("button, a")].map((el) => el.textContent);
	assert.ok(labels.includes("Practice"));
	assert.ok(labels.includes("Open lesson"));
});

test("empty sections hide; notes-only claims have no Open lesson", () => {
	const doc = render("n");
	assert.equal(doc.querySelector('[data-testid="claim-follows"]'), null);
	assert.equal(doc.querySelector('[data-testid="claim-leads"]'), null);
	assert.equal(doc.querySelector('[data-testid="claim-source"]')!.textContent, "Source/notes/algebra.md");
	assert.equal(doc.querySelector('[data-testid="claim-path"]')!.textContent, "algebra.md");
	assert.ok(![...doc.querySelectorAll("a")].some((a) => a.textContent === "Open lesson"));
});
