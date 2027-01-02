/** Refreshers: schedule and selection (pure), the saved responses and the
 *  read over synthetic records, and the home's row. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChatRecord, GraphNode } from "../src/core/contracts.ts";
import { newGraphContextMessage, type LhMessage } from "../src/core/native-messages.ts";
import {
	parseRefresherResponse, REFRESHER_POLICY, refresherResting, refresherDueAt, refresherOpening, refresherUses, selectRefresher,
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
const lesson = (chatId: string, n = 0): RefresherLesson => ({ chatId, title: `Title ${chatId}`, lastActiveMs: day(n) });

/** One saved practice session: each entry is a posed and concluded problem. */
function practice(id: string, atMs: number, problems: { target?: string[] | string; outcome: string; rung?: string | null }[], picks: string[] = []): ChatRecord {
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
	it("comes back three days after a miss, then climbs the ladder from its start", () => {
		assert.equal(due(use(8, "missed")), 11);
		assert.equal(due(use(8, "missed"), use(11, "unaided")), 18);
		assert.equal(due(use(8, "missed"), use(11, "unaided"), use(18, "unaided")), 46);
	});
	it("a hint that left the retrieval to the learner repeats the first wait", () => {
		assert.equal(due(use(8, "hinted")), 15);
		assert.equal(due(use(8, "unaided"), use(36, "hinted")), 43);
	});
	it("a successful retest on the same day does not cancel the miss", () => {
		assert.equal(due(use(8, "missed"), use(8.01, "unaided")), 11.01);
	});
	it("waits 7, 28 and 90 days and ends after three successes that were due", () => {
		assert.equal(due(use(8, "unaided")), 36);
		assert.equal(due(use(8, "unaided"), use(8.01, "unaided")), 36.01, "one day is one success");
		assert.equal(due(use(8, "unaided"), use(36, "unaided")), 126);
		assert.equal(due(use(8, "unaided"), use(36, "unaided"), use(126, "unaided")), null);
	});
	it("practice long before the idea was due only postpones it", () => {
		assert.equal(due(use(2, "unaided"), use(3, "unaided"), use(4, "unaided")), 11);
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
		assert.equal(select(day(97), [node("a")]), null);
	});
	it("takes the ideas most others build on and never more than two per lesson day", () => {
		const nodes = ["a", "b", "c", "d", "e"].map((id) => node(id));
		const chains = [{ premises: ["d", "e"], conclusion: "x" }, { premises: ["e"], conclusion: "y" }];
		assert.deepEqual(ids(select(day(7), nodes, { chains })), ["e", "d"]);
		const uses = ["e", "d"].map((id) => use(7, "unaided", id));
		assert.equal(select(day(8), nodes, { chains, uses }), null, "the lesson's other ideas do not follow the next day");
	});
	it("mixes due lessons, newest due first", () => {
		const nodes = [node("a", "old"), node("b", "old"), node("c", "new"), node("d", "new")];
		const offer = select(day(9), nodes, { lessons: [lesson("old"), lesson("new", 2)] });
		assert.deepEqual(ids(offer), ["c", "a", "d"]);
		assert.deepEqual(offer?.lessons.map((entry) => entry.chatId), ["new", "old"]);
	});
	it("gives other due lessons a turn before repeating an ongoing lesson", () => {
		const ongoing = { ...lesson("a"), messageTimes: new Map([["m3", day(3)], ["m4", day(4)], ["m5", day(5)]]) };
		const nodes = [3, 4, 5].map(n => ({ ...node(`a${n}`), provenance: [{ chatId: "a", messageId: `m${n}` }] }));
		const offer = select(day(12), [...nodes, node("b2", "b")], { lessons: [ongoing, lesson("b", 2)] });
		assert.deepEqual(ids(offer), ["a5", "b2", "a4"]);
	});
	it("joins ideas of one argument into one problem", () => {
		const nodes = ["a", "b", "c", "d", "e"].map((id, index) => node(id, index < 2 ? "one" : index < 4 ? "two" : "three"));
		const offer = select(day(7), nodes, { lessons: [lesson("one"), lesson("two"), lesson("three")], chains: [{ premises: ["a"], conclusion: "e" }, { premises: ["b", "c"], conclusion: "z" }] });
		assert.deepEqual(ids(offer), ["a", "e", "c", "b", "d"]);
		assert.equal(offer?.problems, 3);
		assert.match(refresherOpening(offer!), /^Refresher: Title one, Title three, Title two\n\nPose 3 short, mixed problems.*one problem per group/);
	});
	it("an endless lesson still brings back what it taught earlier, two ideas per day taught", () => {
		const endless: RefresherLesson = { chatId: "lesson", title: "Endless", lastActiveMs: day(20), messageTimes: new Map([["m0", day(0)], ["m2", day(2)], ["m19", day(19)]]) };
		const on = (id: string, messageId: string): GraphNode => ({ ...node(id), provenance: [{ chatId: "lesson", messageId }] });
		const nodes = [..."abc"].map((id) => on(id, "m0")).concat(on("e", "m2"), on("f", "m19"));
		const uses = [..."ab"].map((id) => use(8, "unaided", id));
		assert.deepEqual(ids(select(day(20), nodes, { lessons: [endless], uses })), ["e"]);
		assert.deepEqual(ids(select(day(26), nodes, { lessons: [endless], uses, stoppedAtMs: new Map([["lesson", day(10)]]) })), ["f"], "stopping ends what was taught so far");
	});
	it("does not mistake practice immediately after re-teaching for spaced retrieval", () => {
		const lessons = [lesson("first"), lesson("again", 8)];
		const nodes = [node("a", "first", "again")];
		assert.deepEqual(ids(select(day(11), nodes, { lessons, uses: [use(8.01, "unaided")] })), ["a"]);
	});
	it("applies the daily cap to ideas still eligible after a stop", () => {
		const lessonA = { ...lesson("a"), messageTimes: new Map([["morning", day(10)], ["later", day(10.2)]]) };
		const nodes = ["a", "b", "c"].map((id, i) => ({ ...node(id), provenance: [{ chatId: "a", messageId: i < 2 ? "morning" : "later" }] }));
		assert.deepEqual(ids(select(day(18), nodes, { lessons: [lessonA], stoppedAtMs: new Map([["a", day(10.1)]]) })), ["c"]);
	});
	it("retains which picks belong together without putting their names in the opening", () => {
		const names = ["a", "b", "c", "d"];
		const group = (premises: string[]) => select(day(7), names.map(id => node(id, id)), {
			lessons: names.map(id => lesson(id)), chains: [{ premises, conclusion: "z" }],
		})!;
		const first = group(["a", "b"]), last = group(["c", "d"]);
		assert.deepEqual(first.ideas, last.ideas);
		assert.deepEqual(first.problemSizes, [2, 1, 1]);
		assert.deepEqual(last.problemSizes, [1, 1, 2]);
		assert.notEqual(refresherOpening(first), refresherOpening(last));
		assert.doesNotMatch(refresherOpening(first), /Name a|Statement a/);
	});
	it("an idea taught again keeps its schedule but rests for three days", () => {
		const nodes = [node("a", "lesson", "again")];
		const lessons = [lesson("lesson"), { ...lesson("again", 6), messageTimes: new Map([["", day(6)]]) }];
		assert.equal(select(day(8), nodes, { lessons }), null);
		assert.deepEqual(ids(select(day(9), nodes, { lessons })), ["a"]);
	});
	it("does not revive a stopped idea when its unanchored lesson continues", () => {
		const old = node("old");
		const fresh = { ...node("fresh"), createdAt: new Date(day(10)).toISOString() };
		const offers = select(day(17), [old, fresh], {
			lessons: [lesson("lesson", 10)], stoppedAtMs: new Map([["lesson", day(8)]]), stoppedIdeas: new Set(["old"]),
		});
		assert.deepEqual(ids(offers), ["fresh"]);
	});
	it("skips ideas without a saved lesson", () => {
		assert.equal(select(day(7), [node("a", "src_notes")]), null);
	});
	it("the opening message names the lesson, never an idea", () => {
		const opening = refresherOpening(select(day(7), [node("a"), node("b")])!);
		assert.match(opening, /^Refresher: Title lesson\n\nPose 2 short, mixed problems/);
		assert.doesNotMatch(opening, /Name a|Statement a/);
	});
});

describe("uses from saved practice", () => {
	it("counts a solvedWithHints outcome by the hint that was actually needed", () => {
		for (const [rung, result] of [["R1", "hinted"], ["R3", "missed"], [null, "missed"]] as const) {
			const record = practice("p", day(8), [{ target: ["a"], outcome: "solvedWithHints", rung }]);
			const uses = refresherUses(record, [node("a")]);
			assert.equal(uses[0]?.result, result);
			assert.equal(refresherDueAt(learned, uses, REFRESHER_POLICY), day(result === "hinted" ? 15 : 11));
		}
	});
	it("reads the same encoded conclusion values that a successful tool call accepted", () => {
		const record = practice("p", day(8), [
			{ target: ["a"], outcome: '"solved"', rung: "null" }, { target: ["b"], outcome: "solvedWithHints", rung: '"R1"' },
		]);
		assert.deepEqual(refresherUses(record, [node("a"), node("b")]).map(use => use.result), ["unaided", "hinted"]);
	});
	it("uses saved pick names rather than crediting a different idea that now has the name", () => {
		const record = practice("p", day(8), [{ target: '["Name a"]', outcome: "solved" }]);
		record.messages.unshift(newGraphContextMessage([{ id: "a", name: "Name a", statement: "At the time." }], []));
		const graph = [{ ...node("a"), name: "Renamed" }, { ...node("b"), name: "Name a" }];
		assert.deepEqual(refresherUses(record, graph), [{ ideaId: "a", atMs: day(8), result: "unaided" }]);
		assert.ok(!refresherUses(record, graph.slice(1)).some(use => use.ideaId === "b"), "deleted ideas do not transfer their evidence");
	});
	it("separates unaided, hinted and missed; names resolve to ids", () => {
		const record = practice("p", day(8), [
			{ target: ["a"], outcome: "solved" }, { target: ["Name b"], outcome: "solved", rung: "R0" },
			{ target: ["c"], outcome: "surrendered", rung: "R5" }, { target: ["e"], outcome: "solved", rung: "R3" }, { outcome: "solved" },
		], ["a", "d"]);
		assert.deepEqual(refresherUses(record, ["a", "b", "c", "d", "e"].map((id) => node(id))).map(({ ideaId, result }) => [ideaId, result]),
			[["a", "unaided"], ["b", "hinted"], ["c", "missed"], ["e", "missed"], ["d", "picked"]]);
	});
});

describe("saved responses", () => {
	const response = { type: "later", at: new Date(day(7)).toISOString(), policy: "week-v1", lessons: ["lesson"], ideas: ["a"] };
	it("rejects malformed input", () => {
		assert.deepEqual(parseRefresherResponse(response), response);
		for (const bad of [null, [], { ...response, type: "seen" }, { ...response, at: "soon" }, { ...response, ideas: [] }, { ...response, lessons: [1] }, { ...response, chatId: "../x" }, { ...response, type: "started" }, { ...response, type: "started", chatId: "z".repeat(201) }, { ...response, chatId: "chat_1" }]) {
			assert.equal(parseRefresherResponse(bad), null, JSON.stringify(bad));
		}
	});
	it("any response rests offers until the next local day", () => {
		const saved = [parseRefresherResponse(response)!];
		assert.equal(refresherResting(saved, day(7.1)), true);
		assert.equal(refresherResting(saved, day(8)), false);
		const started = [{ ...saved[0]!, type: "started" as const, chatId: "practice" }];
		assert.equal(refresherResting(started, day(9.9)), true, "a started refresher rests three days");
		assert.equal(refresherResting(started, day(10)), false);
	});
});

describe("the refresher route", () => {
	it("reads saved records, rests for the day after a response, and honors the setting", async () => {
		const { currentRefresher } = await import("../src/server/refreshers.ts");
		const { stores } = await import("../src/server/stores.ts");
		const { GET, POST } = await import("../app/api/refresher/route.ts");
		const post = (body: unknown) => POST(new Request("http://localhost/api/refresher", { method: "POST", body: JSON.stringify(body) }));
		const chat = stores.chatStore.createChat("Entropy");
		// Native evidence excludes bound plugin records (v3); one unrelated
		// session must not disable the entire feature.
		writeFileSync(join(data, "chats", "other.json"), JSON.stringify({ ...chat, id: "other", kind: "external:quiz", version: 3 }));
		stores.graphStore.appendNode(node("n_entropy", chat.id));
		const later = Date.parse(chat.updatedAt) + 8 * DAY;

		assert.deepEqual(await (await GET()).json(), { offer: null }, "nothing on the day of the lesson");
		const offer = (await currentRefresher(later))!;
		assert.deepEqual(offer.lessons, [{ chatId: chat.id, title: "Entropy" }]);

		const body = { policy: offer.policy, lessons: [chat.id], ideas: ["n_entropy"] };
		stores.settingsStore.writeSettings({ version: 1, general: { refreshers: false } });
		assert.equal(await currentRefresher(later), null);
		assert.equal((await post({ ...body, type: "stopped" })).status, 409);
		stores.settingsStore.writeSettings({ version: 1 });
		assert.ok(await currentRefresher(later), "a stale tab couldn't suppress the lesson");

		assert.equal((await post({ type: "started" })).status, 400);
		assert.equal((await post({ ...body, type: "started" })).status, 400);
		const session = stores.chatStore.createChat("Refresher", "practice");
		const started = { ...body, type: "started", chatId: session.id, at: "1999-01-01T00:00:00Z" };
		assert.equal((await post(started)).status, 204);
		assert.equal((await post(started)).status, 204, "retry after a lost reply");
		assert.equal((await post({ ...body, type: "stopped" })).status, 409, "a second tab cannot overwrite the first choice");
		const saved = JSON.parse(readFileSync(join(data, "refreshers.jsonl"), "utf8"));
		assert.equal(saved.chatId, session.id);
		assert.ok(Date.parse(saved.at) > Date.parse(chat.createdAt) - DAY, "the server stamps the time");
		assert.equal(await currentRefresher(), null);
		assert.ok(await currentRefresher(later), "another day offers again");
	});
});

describe("the home row", () => {
	it("names lessons and the size, not the ideas", async () => {
		const { RefresherOfferRow } = await import("../components/refresher-offer.tsx");
		const html = renderToStaticMarkup(
			<RefresherOfferRow
				offer={{ policy: "week-v1", lessons: [{ chatId: "x", title: "Entropy" }], ideas: [{ id: "a", name: "Secret idea", statement: "Secret statement" }], problems: 1 }}
				onStart={() => {}} onLater={() => {}} onStop={() => {}}
			/>,
		);
		assert.match(html, /Entropy/);
		assert.match(html, /1 problem</);
		assert.doesNotMatch(html, /Secret/);
	});
});
