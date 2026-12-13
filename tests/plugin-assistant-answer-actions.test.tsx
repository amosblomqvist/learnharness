import React, { act, useRef } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { assistantAnswerActionsFor, eligibleAssistantAnswer, PluginAssistantAnswerActions } from "../components/plugin-assistant-answer-actions.tsx";
import { usePlugins } from "../components/plugins.tsx";
import { usePageSurfaceBoundary } from "../components/plugin-surfaces.tsx";
import { projectView } from "../src/core/view.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { PluginAssistantAnswer, PluginAssistantAnswerActionContext, PluginFrontendContext } from "../src/core/plugins.ts";
import { mountPluginChrome, pluginInfo } from "./helpers/plugin-chrome.tsx";

const first = { messageId: "m-native", partId: "m-native-t0", markdown: "**First answer**\n\n$E = mc^2$" };
const second = { messageId: "m-other", partId: "m-other-t0", markdown: "Second answer" };
const placement = { id: "beside-prose", actionId: "collect", location: "assistant-answer", sessions: ["teaching"] } as const;

function Page({ kind = "teaching", answers = [first, second] }: {
	kind?: "teaching" | "practice";
	answers?: PluginAssistantAnswer[];
}) {
	const body = useRef<HTMLDivElement>(null);
	const target = usePageSurfaceBoundary({ bodyRef: body, active: true, viewKey: "session-1" });
	const { manager, snapshot } = usePlugins();
	const items = assistantAnswerActionsFor(snapshot.plugins, kind);
	return <div ref={body}>{answers.map(answer => <article key={answer.partId} data-fixture-answer={answer.partId}>
		{target && manager && <PluginAssistantAnswerActions items={items} manager={manager} sessionId="session-1" kind={kind} surfaceTarget={target} answer={answer} />}
		<div data-source-message-id={answer.messageId}>{answer.markdown}</div>
	</article>)}</div>;
}

const controls = (document: Document) => Array.from(document.querySelectorAll<HTMLButtonElement>("[data-plugin-answer-action]"));

test("only settled, confirmed rendered prose is eligible, including the learner-facing output tool", () => {
	const message: LhMessage = {
		id: first.messageId, role: "assistant", api: "openai-completions", provider: "openai", model: "fixture",
		stopReason: "stop", timestamp: 1,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		content: [
			{ type: "thinking", thinking: "Private reasoning fixture" },
			{ type: "text", text: first.markdown },
			{ type: "toolCall", id: "note", name: "send_to_user", arguments: { message: "Shown *example*", other: "Not shown" } },
			{ type: "toolCall", id: "other", name: "read", arguments: { path: "hidden-fixture.md" } },
		],
	};
	const projected = projectView([message])[0]!.parts;
	const confirmed = new Set([message.id]);
	const pick = (part = projected[2]!, streaming = false) => eligibleAssistantAnswer(part, message.id, confirmed, streaming);
	const answers = projected.flatMap(part => pick(part) ?? []);
	assert.deepEqual(answers, [first, { messageId: first.messageId, partId: "m-native-t1", markdown: "Shown *example*" }]);
	const text = projected.find(part => part.id === first.partId)!;
	assert.equal(eligibleAssistantAnswer(text, message.id, new Set(), false), undefined, "unconfirmed");
	assert.equal(eligibleAssistantAnswer(text, undefined, confirmed, false), undefined, "unaddressable");
	assert.equal(pick({ ...text, text: " " }), undefined, "blank");
	assert.equal(pick({ ...text, state: "streaming" }), undefined, "partial");
	assert.equal(pick(text, true), undefined, "active Markdown buffer");
});

test("explicit placement exposes only the clicked answer, after the click, and shares the action busy guard", async () => {
	let ctx!: PluginFrontendContext;
	let release!: () => void;
	const entered: PluginAssistantAnswerActionContext[] = [], inspected: PluginAssistantAnswerActionContext[] = [];
	const f = await mountPluginChrome({ activate(value) {
		ctx = value;
		ctx.registerAction({ id: "collect", name: "Add this answer to notes", disabled(context) {
			if (context.placement !== "assistant-answer") return true;
			inspected.push(context);
			return false;
		}, run(context) {
			if (context.placement !== "assistant-answer") return assert.fail("not an assistant answer context");
			entered.push(context);
			return new Promise<void>(resolve => { release = resolve; });
		} });
	} }, <Page />, { pathname: "/chat/session-1" });
	try {
		assert.deepEqual(controls(f.document), [], "registerAction alone creates no answer chrome");
		assert.throws(() => ctx.placeAction({ ...placement, sessions: [] }), /explicit session targets/);
		assert.throws(() => ctx.placeAction({ ...placement, actionId: "missing" }), /registered action/);
		const sessions: ("teaching" | "practice")[] = ["teaching"];
		await act(async () => { ctx.placeAction({ ...placement, sessions }); });
		sessions.push("practice");
		await f.render(<Page kind="practice" />);
		assert.deepEqual(controls(f.document), [], "explicit session filters are captured at registration");
		await f.render(<Page />);
		const buttons = controls(f.document);
		assert.equal(buttons.length, 2);
		assert.equal(buttons[0]!.getAttribute("type"), "button");
		assert.equal(buttons[0]!.getAttribute("aria-label"), "Add this answer to notes");
		assert.ok(buttons[0]!.closest("[data-session-find-exclude]"));
		assert.deepEqual(inspected, [], "not disclosed on render or view change");
		await f.click(buttons[1]!);
		assert.equal(entered.length, 1);
		const context = entered[0]!;
		assert.equal(inspected[0], context);
		assert.deepEqual(Object.keys(context).sort(), ["answer", "kind", "placement", "sessionId", "signal", "surface", "surfaceTarget"]);
		assert.equal(context.sessionId, "session-1");
		assert.equal(context.surface, "assistant-answer");
		assert.deepEqual(context.answer, second);
		assert.ok(Object.isFrozen(context) && Object.isFrozen(context.answer));
		assert.equal(controls(f.document)[0]!.getAttribute("aria-busy"), "true");
		await f.click(buttons[0]!);
		assert.equal(entered.length, 1);
		assert.equal(inspected.length, 1, "busy exits before giving the predicate more text");
		await act(async () => { release(); });
		await f.render(<Page answers={[first, { ...second, markdown: "Changed after capture" }]} />);
		assert.deepEqual(context.answer, second);
		assert.equal(context.signal.aborted, false, "still valid in this originating page");
	} finally { await f.close(); }
	assert.equal(entered[0]!.signal.aborted, true, "page departure expires the invocation scope");
});

test("revoked placements and actions expire dispatches; plugin deactivation retires the buttons", async () => {
	let ctx!: PluginFrontendContext, offAction!: () => void, offPlacement!: () => void;
	const entered: PluginAssistantAnswerActionContext[] = [];
	const register = (value: PluginFrontendContext) => value.registerAction({ id: "collect", name: "Collect", run(context) {
		if (context.placement === "assistant-answer") entered.push(context);
	} });
	const f = await mountPluginChrome({ activate(value) {
		ctx = value;
		offAction = register(ctx);
		offPlacement = ctx.placeAction(placement);
	} }, <Page />, { pathname: "/chat/session-1" });
	try {
		const old = controls(f.document)[0]!;
		await f.click(old);
		assert.equal(entered.length, 1);
		const [previous] = assistantAnswerActionsFor(f.owner.manager.getSnapshot().plugins, "teaching");
		await act(async () => { offPlacement(); offPlacement = ctx.placeAction(placement); });
		assert.equal(entered[0]!.signal.aborted, true);
		assert.equal(f.owner.manager.tryRunAssistantAnswerAction(previous!.pluginId, previous!.action, previous!.placement, () => {
			assert.fail("a stale placement must never capture text");
		}), false);
		await f.click(controls(f.document)[0]!);
		assert.equal(entered.length, 2);
		await act(async () => { offAction(); });
		assert.equal(entered[1]!.signal.aborted, true);
		assert.deepEqual(controls(f.document), []);
		await act(async () => { offAction = register(ctx); });
		await f.click(controls(f.document)[0]!);
		assert.equal(entered.length, 3);
		await act(async () => { f.owner.manager.reconcile([{ ...pluginInfo(), enabled: false, status: "disabled" }]); });
		assert.ok(entered.every(context => context.signal.aborted));
		assert.deepEqual(controls(f.document), []);
	} finally { await f.close(); }
});
