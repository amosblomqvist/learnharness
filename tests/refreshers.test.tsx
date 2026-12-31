/** Refreshers: schedule and selection (pure), the saved responses and the
 *  read over synthetic records, and the home's row. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChatRecord, GraphNode } from "../src/core/contracts.ts";
import { newGraphContextMessage, type LhMessage } from "../src/core/native-messages.ts";
import {
	parseRefresherResponse, REFRESHER_POLICY, refresherAnsweredToday, refresherDueAt, refresherOpening, refresherUses, selectRefresher,
	type RefresherLesson, type RefresherUse,
} from "../src/core/refreshers.ts";

const data = mkdtempSync(join(tmpdir(), "lh-refreshers-"));
process.env.LH_DATA_DIR = data;
after(() => rmSync(data, { recursive: true, force: true }));

const DAY = 86_400_000;
const learned = new Date(2026, 5, 1, 12).getTime();
const day = (n: number) => learned + n * DAY;
const use = (n: number, result: RefresherUse["result"], ideaId = "a"): RefresherUse => ({ ideaId, atMs: day(n), result });
const node = (id: string, ...chats: string[]): GraphNode => ({
	id, name: `Name ${id}`, statement: `Statement ${id}.`, aliases: [], createdAt: new Date(learned).toISOString(),
	provenance: (chats.length ? chats : ["lesson"]).map((chatId) => ({ chatId, messageId: "" })),
});
const lesson = (chatId: string, n = 0): RefresherLesson => ({ chatId, title: `Title ${chatId}`, learnedAtMs: day(n) });

/** One saved practice session: each entry is a posed and concluded problem. */
function practice(id: string, atMs: number, problems: { target?: string[]; outcome: string; rung?: string | null }[], picks: string[] = []): ChatRecord {
	const messages: LhMessage[] = picks.length ? [newGraphContextMessage(picks.map((pick) => ({ id: pick, name: pick, statement: pick })), [])] : [];
	const call = (callId: string, name: string, args: object): LhMessage[] => [
		{
			id: `m_${callId}`, timestamp: atMs, role: "assistant", content: [{ type: "toolCall", id: callId, name, arguments: args as never }],
			api: "openai-completions", provider: "openai", model: "fixture-model", stopReason: "toolUse",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		},
		{ id: `r_${callId}`, timestamp: atMs, role: "toolResult", toolCallId: callId, toolName: name, content: [], details: {}, isError: false },
	];
	problems.forEach(({ target, outcome, rung = null }, index) => messages.push(
		...call(`${id}_p${index}`, "problem", { statement: "Try this.", mode: "recall", modelSolution: "Because.", ...(target ? { target } : {}) }),
		...call(`${id}_c${index}`, "conclude", { outcome, verdict: "Read.", rung, missClass: null, retest: false }),
	));
	return { id, title: id, kind: "practice", createdAt: new Date(atMs).toISOString(), updatedAt: new Date(atMs).toISOString(), messages, version: 3 } as ChatRecord;
}

describe("refresher schedule", () => {
	const due = (...uses: RefresherUse[]) => {
		const at = refresherDueAt(learned, uses, REFRESHER_POLICY);
		return at === null ? null : (at - learned) / DAY;
	};
	it("first comes a week after the lesson; same-day practice does not count", () => {
		assert.equal(due(), 7);
		assert.equal(due(use(0.2, "unaided")), 7);
	});
	it("comes back after three days when the idea did not come unaided", () => {
		assert.equal(due(use(8, "not-yet")), 11);
	});
	it("a successful retest on the same day does not cancel the miss", () => {
		assert.equal(due(use(8, "not-yet"), use(8.01, "unaided")), 11.01);
	});
	it("waits four weeks after an unaided success and ends after two in a row", () => {
		assert.equal(due(use(8, "unaided")), 36);
		assert.equal(due(use(8, "unaided"), use(36, "unaided")), null);
		assert.equal(due(use(8, "unaided"), use(8.01, "unaided")), 36.01, "one day is one success");
		assert.equal(due(use(8, "unaided"), use(36, "not-yet"), use(39, "unaided")), 67, "a miss starts over");
	});
	it("an idea that was picked but never reached waits three days", () => {
		assert.equal(due(use(8, "picked")), 11);
		assert.equal(due(use(8, "unaided"), use(9, "picked")), 36);
	});
});

describe("refresher selection", () => {
	const select = (nowMs: number, nodes: GraphNode[], extra: Partial<Parameters<typeof selectRefresher>[0]> = {}) =>
		selectRefresher({ nowMs, nodes, lessons: [lesson("lesson")], chains: [], uses: [], ...extra });
	const ids = (offer: ReturnType<typeof select>) => offer?.ideas.map((idea) => idea.id);

	it("offers nothing before a week and lets an unanswered offer lapse", () => {
		assert.equal(select(day(6.9), [node("a")]), null);
		assert.deepEqual(ids(select(day(7), [node("a")])), ["a"]);
		assert.equal(select(day(28), [node("a")]), null);
	});
	it("takes the ideas most others build on and never more than three per lesson", () => {
		const nodes = ["a", "b", "c", "d", "e"].map((id) => node(id));
		const chains = [{ premises: ["d", "e"] }, { premises: ["e"] }];
		assert.deepEqual(ids(select(day(7), nodes, { chains })), ["e", "d", "a"]);
		const uses = ["e", "d", "a"].map((id) => use(7, "unaided", id));
		assert.equal(select(day(8), nodes, { chains, uses }), null, "the lesson's other ideas do not follow the next day");
	});
	it("mixes due lessons, newest due first", () => {
		const nodes = [node("a", "old"), node("b", "old"), node("c", "new"), node("d", "new")];
		const offer = select(day(9), nodes, { lessons: [lesson("old"), lesson("new", 2)] });
		assert.deepEqual(ids(offer), ["c", "a", "d"]);
		assert.deepEqual(offer?.lessons.map((entry) => entry.chatId), ["new", "old"]);
	});
	it("an idea met again in a later lesson waits for that lesson's week", () => {
		assert.equal(select(day(8), [node("a", "lesson", "again")], { lessons: [lesson("lesson"), lesson("again", 5)] }), null);
	});
	it("skips stopped lessons and ideas without a saved lesson", () => {
		assert.equal(select(day(7), [node("a")], { stoppedLessons: new Set(["lesson"]) }), null);
		assert.equal(select(day(7), [node("a", "src_notes")]), null);
	});
	it("the opening message names the lesson, never an idea", () => {
		const opening = refresherOpening(select(day(7), [node("a"), node("b")])!);
		assert.match(opening, /^Refresher: Title lesson\n\nPose 2 short problems/);
		assert.doesNotMatch(opening, /Name a|Statement a/);
	});
});

describe("uses from saved practice", () => {
	it("only a solve without any hint is unaided; names resolve to ids", () => {
		const record = practice("p", day(8), [
			{ target: ["a"], outcome: "solved" }, { target: ["Name b"], outcome: "solved", rung: "R0" },
			{ target: ["c"], outcome: "surrendered", rung: "R5" }, { outcome: "solved" },
		], ["a", "d"]);
		assert.deepEqual(refresherUses(record, ["a", "b", "c", "d"].map((id) => node(id))).map(({ ideaId, result }) => [ideaId, result]),
			[["a", "unaided"], ["b", "not-yet"], ["c", "not-yet"], ["d", "picked"]]);
	});
});

describe("saved responses", () => {
	const response = { type: "later", at: new Date(day(7)).toISOString(), policy: "week-v1", lessons: ["lesson"], ideas: ["a"] };
	it("rejects malformed input", () => {
		assert.deepEqual(parseRefresherResponse(response), response);
		for (const bad of [null, [], { ...response, type: "seen" }, { ...response, at: "soon" }, { ...response, ideas: [] }, { ...response, lessons: [1] }, { ...response, chatId: "../x" }]) {
			assert.equal(parseRefresherResponse(bad), null, JSON.stringify(bad));
		}
	});
	it("any response rests offers until the next local day", () => {
		const saved = [parseRefresherResponse(response)!];
		assert.equal(refresherAnsweredToday(saved, day(7.1)), true);
		assert.equal(refresherAnsweredToday(saved, day(8)), false);
	});
});

describe("the refresher route", () => {
	it("reads saved records, rests for the day after a response, and honors the setting", async () => {
		const { currentRefresher } = await import("../src/server/refreshers.ts");
		const { stores } = await import("../src/server/stores.ts");
		const { GET, POST } = await import("../app/api/refresher/route.ts");
		const post = (body: unknown) => POST(new Request("http://localhost/api/refresher", { method: "POST", body: JSON.stringify(body) }));
		const chat = stores.chatStore.createChat("Entropy");
		stores.graphStore.appendNode(node("n_entropy", chat.id));
		const later = Date.parse(chat.updatedAt) + 8 * DAY;

		assert.deepEqual(await (await GET()).json(), { offer: null }, "nothing on the day of the lesson");
		const offer = currentRefresher(later)!;
		assert.deepEqual(offer.lessons, [{ chatId: chat.id, title: "Entropy" }]);

		stores.settingsStore.writeSettings({ version: 1, graph: { refreshers: false } });
		assert.equal(currentRefresher(later), null);
		stores.settingsStore.writeSettings({ version: 1, graph: {} });

		assert.equal((await post({ type: "started" })).status, 400);
		const body = { policy: offer.policy, lessons: [chat.id], ideas: ["n_entropy"] };
		assert.equal((await post({ ...body, type: "started", chatId: "chat_practice", at: "1999-01-01T00:00:00Z" })).status, 204);
		const saved = JSON.parse(readFileSync(join(data, "refreshers.jsonl"), "utf8"));
		assert.equal(saved.chatId, "chat_practice");
		assert.ok(Date.parse(saved.at) > Date.parse(chat.createdAt) - DAY, "the server stamps the time");
		assert.equal(currentRefresher(), null);
		assert.ok(currentRefresher(later), "another day offers again");

		assert.equal((await post({ ...body, type: "stopped" })).status, 204);
		assert.equal(currentRefresher(later), null);
	});
});

describe("the home row", () => {
	it("names lessons and the size, not the ideas", async () => {
		const { RefresherOfferRow } = await import("../components/refresher-offer.tsx");
		const html = renderToStaticMarkup(
			<RefresherOfferRow
				offer={{ policy: "week-v1", lessons: [{ chatId: "x", title: "Entropy" }], ideas: [{ id: "a", name: "Secret idea", statement: "Secret statement" }] }}
				onStart={() => {}} onLater={() => {}} onStop={() => {}}
			/>,
		);
		assert.match(html, /Entropy/);
		assert.match(html, /1 problem</);
		assert.doesNotMatch(html, /Secret/);
	});
});
