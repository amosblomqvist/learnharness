import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { tourSteps } from "../components/first-run-tour.tsx";
import { markTourSeen, readOnboarding } from "../src/server/onboarding.ts";
import { filterPalette, paletteItems } from "../components/palette-items.ts";

test("five steps; a target that isn't on screen becomes a centered card", () => {
	const { document } = parseHTML(`<html><body><form data-testid="home-start"></form><div><a data-testid="nav-practice"></a></div><div data-testid="model-control"></div></body></html>`);
	const visibleEls = new Set([document.querySelector('[data-testid="home-start"]'), document.querySelector('[data-testid="model-control"]')]);
	for (const el of document.querySelectorAll("*")) (el as unknown as { getClientRects: () => unknown[] }).getClientRects = () => (visibleEls.has(el) ? [{}] : []);
	const steps = tourSteps(document as unknown as Document);
	assert.deepEqual(steps.map((s) => s.popover?.title), ["Start here", "Your lessons and quizzes", "⌘K for anything", "Your knowledge graph", "The model teaching you"]);
	assert.equal((steps[0]!.element as Element).getAttribute("data-testid"), "home-start");
	assert.equal(steps[1]!.element, undefined, "the sidebar is hidden and has no open button here");
	assert.match(steps[1]!.popover!.description!, /Open it with/);
	assert.equal(steps[3]!.element, undefined);
	assert.equal((steps[4]!.element as Element).getAttribute("data-testid"), "model-control");
});

test("the tour is remembered with the data, once", () => {
	const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "jlt-onboarding-")), "onboarding.json");
	assert.equal(readOnboarding(file).tourSeenAt, null);
	markTourSeen(file, new Date("2026-11-29T00:00:00Z"));
	assert.equal(readOnboarding(file).tourSeenAt, "2026-11-29T00:00:00.000Z");
	fs.writeFileSync(file, "{broken");
	assert.equal(readOnboarding(file).tourSeenAt, null);
});

test("⌘K can replay it", () => {
	const item = filterPalette(paletteItems({ chats: [], pathname: "/chat/x" }), "tour").find((i) => i.id === "show-tour");
	assert.deepEqual(item?.effect, { kind: "navigate", href: "/?tour=1" });
});
