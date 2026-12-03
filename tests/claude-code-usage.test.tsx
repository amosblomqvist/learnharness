import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderWithInteractionLayers as renderToStaticMarkup } from "./interaction-layer-render.tsx";
import { CLAUDE_CODE_MODELS } from "../src/agent/claude-code/provider.ts";
import { isSubscriptionModel, sumSteps, type TurnUsage } from "../src/core/index.ts";
import { graphCostSummary } from "../src/core/cost-summary.ts";
import { accumulateJobUsage } from "../src/core/contracts/jobs.ts";
import { callCost, jobCost, sessionCost } from "../src/server/pricing.ts";
import { toModelDto, toRoutedModelDto } from "../src/server/model-catalog.ts";
import { piModels } from "../src/agent/models.ts";
import { formatUsd } from "../components/usage-format.ts";
import { ModelMenuList } from "../components/settings/model-menu.tsx";
import { StatsBar } from "../components/stats-bar.tsx";

const step = { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 50, cacheWriteTokens: 0, reasoningTokens: undefined };
for (const model of CLAUDE_CODE_MODELS) test(`${model.id}: a Claude Code call is priced at the Anthropic API's rates for the same model, not free or subscription use`, () => {
	const id = `${model.provider}:${model.id}`;
	const turn: TurnUsage = { id: "cli-turn", messageId: "cli-message", at: "2026-10-28T00:00:00Z", model: id, steps: [step] };
	assert(!isSubscriptionModel(id));
	const dollars = callCost(step, `anthropic:${model.id}`);
	assert(dollars !== null && dollars > 0);
	assert.equal(callCost(step, id), dollars);
	const pricing = sessionCost({ turns: [turn] });
	assert.equal(pricing.unpriced, 0); assert.equal(pricing.subscription, undefined);
	assert.equal(pricing.cost, dollars); assert.equal(pricing.turnCosts[turn.id], dollars);
	assert.deepEqual(sumSteps(turn.steps), { ...step, cacheWrite1hTokens: undefined, reasoningTokens: undefined });
	assert.equal(jobCost({ usage: accumulateJobUsage(undefined, id, step) }), jobCost({ usage: accumulateJobUsage(undefined, `anthropic:${model.id}`, step) }));
	assert.notEqual(jobCost({ usage: accumulateJobUsage(undefined, id, step) }), null);
	const html = renderToStaticMarkup(<StatsBar turns={[turn]} pricing={pricing} />);
	assert(html.includes(`data-testid="stats-cost">${formatUsd(dollars)}</span>`));
	assert(!html.includes("CLI"));
	const summary = graphCostSummary({ chats: [{ title: "CLI fixture", extractions: [{ startedAt: 1, at: turn.at, durationMs: 1,
		stages: { extractor: { model: id, steps: [step] }, auditor: { model: id, steps: [step] } },
	}] }], sources: [] }, callCost);
	assert.equal(summary.unpricedRuns, 0); assert.equal(summary.subscriptionRuns, undefined);
	assert.equal(summary.runs[0]!.dollars, dollars + dollars);
});

test("one-hour cache writes cost twice the input rate; stored CLI aliases price as the model they stood for", () => {
	const id = `claude-code:${CLAUDE_CODE_MODELS[0]!.id}`;
	const short = callCost({ ...step, cacheWriteTokens: 1_000_000, cacheWrite1hTokens: 0 }, id)!;
	const long = callCost({ ...step, cacheWriteTokens: 1_000_000, cacheWrite1hTokens: 1_000_000 }, id)!;
	const rates = piModels().getModel("anthropic", CLAUDE_CODE_MODELS[0]!.id)!.cost;
	assert.ok(Math.abs(long - short - (2 * rates.input - rates.cacheWrite)) < 1e-9);
	assert.equal(callCost(step, "claude-code:sonnet"), callCost(step, "anthropic:claude-sonnet-5-5"));
	assert.notEqual(callCost(step, "claude-code:sonnet"), null);
});

test("mixed session totals show dollars and subscription labels, with no CLI label", () => {
	const cli: TurnUsage = { id: "cli", messageId: "cli", at: "2026-10-28T00:00:00Z", model: "claude-code:sonnet", steps: [step] };
	const api = { ...cli, id: "api", messageId: "api", model: "openai:fixture" };
	const pricing = { cost: 0.15, unpriced: 0, turnCosts: { cli: 0.03, api: 0.12 } };
	const html = renderToStaticMarkup(<StatsBar turns={[api, cli]} pricing={pricing} />);
	assert.match(html, /data-testid="stats-cost">\$0\.1500<\/span>/);
	const subscription = { ...cli, id: "plan", messageId: "plan", model: "chatgpt:fixture" };
	const mixed = renderToStaticMarkup(<StatsBar turns={[api, cli, subscription]} pricing={{ ...pricing, subscription: 1, subscriptionProviders: ["ChatGPT"] }} />);
	assert.match(mixed, /data-testid="stats-cost">\$0\.1500 \+ ChatGPT<\/span>/);
});

test("model-catalog API and menus show the Anthropic API's rates for Claude Code models, never the adapter's placeholder zeros", () => {
	const anthropic = (id: string) => piModels().getModel("anthropic", id)!;
	for (const models of [CLAUDE_CODE_MODELS.map(toModelDto), CLAUDE_CODE_MODELS.map((model) => toRoutedModelDto(anthropic(model.id)))]) {
		for (const model of models) {
			const { input, output, cacheRead, cacheWrite } = anthropic(model.id).cost;
			assert.deepEqual(model.cost, { input, output, cacheRead, cacheWrite });
			assert(input > 0 && output > 0);
		}
		const html = renderToStaticMarkup(<ModelMenuList models={models} effectiveId={undefined} onPick={() => {}} />);
		assert.equal((html.match(/USD per 1M tokens in\/out/g) ?? []).length, models.length);
		assert(!html.includes("CLI billing")); assert(!html.includes("Unpriced")); assert(!html.includes("(subscription)"));
	}
});
