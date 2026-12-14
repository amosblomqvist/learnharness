import { test } from "node:test";
import assert from "node:assert/strict";
import { updateStudio, emptyStudio, validStudio } from "../components/experience-state.ts";
import {
	isExperienceSnapshot,
	migrateExperience,
	validExperienceState,
	type ExperienceDelivery,
} from "../src/core/experience.ts";
import { parseChatInput } from "../src/core/input-events.ts";
import { experienceTools } from "../src/agent/tools/experience.ts";
import { experienceDocument } from "../lib/experience-document.ts";

const definition = { id: "balance", title: "Balance", initial: '{"left":0,"right":[]}', html: "<p>Balance the scale</p>" };
const input: ExperienceDelivery = { definition, action: "open", summary: "Try it" };
const start = updateStudio(emptyStudio, { type: "receive", input }, "s");
const work = updateStudio(start, { type: "save", value: '{"left":3,"right":[1,2]}', instance: "s" }, "w");
const edit: ExperienceDelivery = {
	...input,
	action: "edit",
	revision: "w",
	definition: { ...definition, initial: '{"left":0,"right":[],"mass":2}' },
};

test("state crosses chat as data, and stale frame saves cannot overwrite undo", () => {
	assert.ok(validStudio(work));
	assert.ok(isExperienceSnapshot(work.current));
	assert.doesNotThrow(() => parseChatInput({ type: "text", text: "review", board: work.current }));
	const undo = updateStudio(work, { type: "undo" }, "u");
	assert.equal(undo.current?.state, definition.initial);
	assert.equal(updateStudio(undo, { type: "save", value: "{}", instance: "s" }, "z"), undo);
	for (const bad of ["[]", "null", "1", "a".repeat(24001), {}, undefined]) assert.ok(!validExperienceState(bad));
});
test("Practice previews, tracks revisions and carries compatible work", () => {
	const proposal = updateStudio(work, { type: "receive", input: edit }, "p");
	assert.equal(proposal.current, work.current);
	assert.equal(proposal.pending, edit);
	assert.equal(updateStudio(proposal, { type: "decline" }, "d").current, work.current);
	const next = updateStudio(proposal, { type: "accept" }, "n");
	assert.deepEqual(JSON.parse(next.current!.state), { left: 3, right: [1, 2], mass: 2 });
	assert.equal(updateStudio(next, { type: "receive", input: edit }, "x").current, next.current);
});
test("Explain applies compatible changes directly and asks before loss", () => {
	const explain = updateStudio(work, { type: "mode", mode: "Explain" }, "w");
	assert.equal(updateStudio(explain, { type: "receive", input: edit }, "a").current?.revision, "a");
	for (const changed of [
		{ ...definition, initial: '{"left":"3"}' },
		{ ...definition, id: "other" },
	]) {
		assert.equal(migrateExperience(explain.current, changed).resets.length, 2);
		const proposal = updateStudio(explain, { type: "receive", input: { ...edit, definition: changed } }, "p");
		assert.ok(proposal.pending);
		assert.equal(proposal.current, explain.current);
	}
});
test("Test rejects tutor changes and saves the unaided state before help", () => {
	const test = updateStudio(work, { type: "mode", mode: "Test" }, "w");
	assert.equal(updateStudio(test, { type: "receive", input: edit }, "x").current, test.current);
	const guided = updateStudio(test, { type: "receive", input: { action: "hint", summary: "hint", revision: "w" } }, "h");
	assert.equal(guided.current?.mode, "Practice");
	assert.equal(guided.attempts[0], test.current);
	assert.equal(guided.history.length, 0);
});
test("the frame escapes stored data and publishing requires a verified preview", async () => {
	const html = experienceDocument(
		definition.html,
		JSON.stringify({ name: "</script><script>unexpected()" }),
		"Practice",
		{},
		"id",
	);
	assert.ok(!html.includes("</script><script>unexpected()"));
	const [, publish] = experienceTools();
	await assert.rejects(publish.execute("a", { action: "open", preview: "fabricated", summary: "new" }), /Preview/);
});

test("preview exercises the sandbox and publishes only the original document once", async (t) => {
	const { resolveChromeExecutablePath } = await import("../src/agent/subagents/headless.ts");
	if (!resolveChromeExecutablePath()) return t.skip("No system Chromium available");
	const [preview, publish] = experienceTools();
	const html =
		'<button onclick="lesson.save({left:lesson.state.left+1})">Add</button><script>try { parent.document.body; throw Error("not isolated") } catch(e) { if(e.name!=="SecurityError") throw e }</script>';
	const model = { ...definition, html };
	const result = await preview.execute("preview", { definition: model, steps: [{ selector: "button" }] });
	const text = result.content[0]!;
	assert.equal(text.type, "text");
	assert.equal(result.content[1]?.type, "image");
	const response = JSON.parse(text.text);
	assert.equal(JSON.parse(response.afterInteraction).left, 1);
	const command = { action: "open", summary: "Preview", preview: response.preview } as const;
	const published = await publish.execute("open", command);
	assert.deepEqual(published.details, { ...command, definition: model });
	await assert.rejects(publish.execute("replay", command), /Preview/);
	await assert.rejects(
		preview.execute("error", {
			definition: { ...definition, html: "<script>throw Error('preview error')</script>" },
			steps: [],
		}),
		/preview error/,
	);
});

test("preview applies the shared skin over author styles and preserves layout", async (t) => {
	const { resolveChromeExecutablePath } = await import("../src/agent/subagents/headless.ts");
	if (!resolveChromeExecutablePath()) return t.skip("No system Chromium available");
	const [preview] = experienceTools();
	const html = `<style>body{background:navy;color:white}button{background:red!important;border-radius:33px}main{display:grid;color:#eee}</style>
 <main><button class="primary">Action</button><button id="save" onclick="lesson.save({body:getComputedStyle(document.body).backgroundColor,ink:getComputedStyle(this.parentElement).color,layout:getComputedStyle(this.parentElement).display,button:getComputedStyle(this.previousElementSibling).backgroundColor,radius:getComputedStyle(this).borderRadius})">Save</button></main>`;
	const result = await preview.execute("skin", { definition: { ...definition, html }, steps: [{ selector: "#save" }] });
	const text = result.content[0]!;
	assert.equal(text.type, "text");
	assert.deepEqual(JSON.parse(JSON.parse(text.text).afterInteraction), {
		body: "rgb(255, 255, 255)",
		ink: "rgb(32, 32, 32)",
		layout: "grid",
		button: "rgb(37, 37, 37)",
		radius: "8px",
	});
});
