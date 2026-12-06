import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { after, before, test } from "node:test";
import type { PluginFrontendContext } from "../src/core/plugins.ts";

// The Language Learning frontend entry against a fake frontend context. Synthetic data only.
const dom = parseHTML("<html><body></body></html>");
const globals = globalThis as Record<string, unknown>;
const saved = new Map<string, PropertyDescriptor | undefined>();
before(() => {
	for (const [key, value] of Object.entries({ window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement })) {
		saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
	}
});
after(() => {
	for (const [key, descriptor] of saved) {
		if (descriptor) Object.defineProperty(globalThis, key, descriptor);
		else delete globals[key];
	}
});

const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)); };
const speechStatus = {
	providers: [{ id: "elevenlabs", label: "ElevenLabs" }], provider: "elevenlabs", hasKey: false, voiceId: "", modelId: "eleven_flash_v2_5", ready: false,
	dialogue: { modelId: "eleven_v4", voices: [], showQuestions: "start", pauseSeconds: 0.4, showSpeaker: true, ready: false }, voicesReadable: true,
};
const repositorySettings = { settings: { languages: [], task: {}, help: {}, outcome: {}, claim: {} }, defaults: {} };

const widget = () => ({ update() {}, dispose() {} });
const defaultUi = { mountSettingsRows: widget, mountButton: widget, mountMarkdown: widget, mountBadge: widget };
const defaultCall = (op: string) => op === "get-status" ? speechStatus : op === "get-settings" ? repositorySettings : {};
const noop = () => () => {};
// A fake frontend context where every register hook does nothing; a test passes only the hooks and calls it varies.
const makeCtx = (overrides: Record<string, unknown> = {}) => ({
	signal: new AbortController().signal, cleanup() {},
	registerSettings: noop, registerQuestionRenderer: noop, registerProblemRenderer: noop, registerToolRenderer: noop,
	registerRecordView: noop, registerSelectionAction: noop, registerAction: noop, placeAction: noop,
	refreshActions() {}, app: { openSettings() {}, openSession() {} },
	async call(op: string) { return defaultCall(op); },
	ui: defaultUi,
	onNotification: noop, onResync: noop,
	...overrides,
}) as unknown as PluginFrontendContext;
// A register hook that files each renderer under its id.
const collect = (renderers: Map<string, any>) => (renderer: { id: string }) => { renderers.set(renderer.id, renderer); return () => {}; };
const versioned = (renderers: Map<string, any>, id: string) => {
	const renderer = renderers.get(id);
	assert.deepEqual(renderer.supportedContractVersions, [1]);
	return renderer;
};

test("one frontend activation registers both parts once, with one settings page of two sections, and cleanup releases all", async () => {
	const { activate } = await import("../plugins/language-learning/src/main.ts");
	const live = new Map<string, number>();
	const register = (kind: string) => { live.set(kind, (live.get(kind) ?? 0) + 1); let done = false; return () => { if (!done) { done = true; live.set(kind, live.get(kind)! - 1); } }; };
	const cleanups: (() => void)[] = [];
	const settingsMounts: ((container: HTMLElement, signal: AbortSignal) => unknown)[] = [];
	const calls: string[] = [];
	const host = new AbortController();
	const ctx = makeCtx({
		signal: host.signal,
		cleanup(fn: () => void) { cleanups.push(fn); },
		registerSettings(mount: (container: HTMLElement, signal: AbortSignal) => unknown) { settingsMounts.push(mount); return register("settings"); },
		registerQuestionRenderer: () => register("question renderer"),
		registerProblemRenderer: () => register("problem renderer"),
		registerToolRenderer: () => register("tool renderer"),
		registerRecordView: () => register("record view"),
		registerSelectionAction: () => register("selection action"),
		registerAction: () => register("action"),
		placeAction: () => register("placement"),
		async call(op: string) { calls.push(op); return defaultCall(op); },
		onNotification: () => register("notification"),
		onResync: () => register("resync"),
	});
	const returned = await activate(ctx as never); // the plugin is typed against its own SDK copy
	if (typeof returned === "function") cleanups.push(returned);
	await flush();

	assert.equal(settingsMounts.length, 1, "one settings page");
	assert.equal(live.get("question renderer"), 4, "the two Listening types, the typed task and the correction scene");
	assert.equal(live.get("problem renderer"), 4, "the drill, story relay, hinge reading and dictogloss");
	assert.equal(live.get("tool renderer"), 1, "the lesson summary card");
	assert.equal(live.get("record view"), 1);
	assert.equal(live.get("selection action"), 1);

	const container = document.createElement("div");
	document.body.append(container);
	const page = new AbortController();
	const unmount = settingsMounts[0]!(container, page.signal);
	await flush();
	const sections = [...container.children].filter(node => node.tagName === "SECTION");
	assert.equal(sections.length, 2, "two sections");
	assert.ok(sections[0]!.querySelector(".lh-listening-settings"), "the speech settings fill the first section");
	assert.ok(sections[1]!.querySelector(".lr-settings"), "the repository settings fill the second section");
	assert.ok(calls.includes("get-status") && calls.includes("get-settings"));
	page.abort();
	if (typeof unmount === "function") unmount();

	for (const fn of cleanups.reverse()) fn();
	host.abort();
	for (const [kind, count] of live) assert.equal(count, 0, `${kind} released`);
});

test("the drill editor shows options or a text box, plays hear drills, and never shows the spoken text before the drill concludes", async () => {
	const { activate } = await import("../plugins/language-learning/src/main.ts");
	const renderers = new Map<string, any>();
	const calls: { op: string; input: unknown }[] = [];
	const ctx = makeCtx({
		registerProblemRenderer: collect(renderers),
		async call(op: string, input: unknown) { calls.push({ op, input }); return defaultCall(op); },
	});
	await activate(ctx as never);
	const renderer = versioned(renderers, "drill");
	const spoken = "我要一碗米饭";
	const mount = (payload: object, submission: unknown = { status: "empty" }) => {
		const container = document.createElement("div");
		const states: any[] = [];
		const handle = renderer.mountSubmissionEditor(container, { chatId: "c1", problemId: `p-${Math.random()}`, contractVersion: 1, signal: new AbortController().signal, active: true, submission,
			input: { statement: "?", mode: "recall", modelSolution: spoken, payload }, onChange: (state: unknown) => states.push(state) });
		return { container, states, handle };
	};
	const picked = mount({ form: "read_pick", target: [{ id: 1 }], options: [{ label: "bowl" }, { label: "cup" }], correctAnswer: "bowl" });
	const radios = [...picked.container.querySelectorAll("input[type=radio]")] as HTMLInputElement[];
	assert.deepEqual(radios.map(radio => radio.value).sort(), ["bowl", "cup"]);
	assert.equal(picked.container.querySelector("[data-testid=listening-audio]"), null, "no audio on a read drill");
	assert.equal(picked.container.querySelector("button.lh-dont-know")?.textContent, "I don't know", "every drill has I don't know");
	const cup = radios.find(radio => radio.value === "cup")!;
	cup.checked = true; cup.dispatchEvent(new window.Event("change"));
	assert.deepEqual(picked.states.at(-1), { status: "ready", value: { status: "answered", choice: "cup" } });
	picked.handle.dispose();
	assert.equal(picked.container.children.length, 0);

	const typed = mount({ form: "write_free", target: [{ id: 1 }] });
	const box = typed.container.querySelector("textarea")!;
	assert.equal(box.placeholder, "Type your answer");
	box.value = "碗"; box.dispatchEvent(new window.Event("input"));
	assert.deepEqual(typed.states.at(-1), { status: "ready", value: { status: "answered", text: "碗" } });
	// In the drill's text box Enter sends and Shift+Enter makes a new line, as in the host's own handling of both keys.
	// Checked through the host's key seam the way the practice dock wires it.
	const { capturePluginQuestionKey, ownPluginQuestionKeys } = await import("../components/plugin-question-keys.ts");
	let sent = 0;
	const release = ownPluginQuestionKeys({ eligible: () => true, contains: target => typed.container.contains(target as Node), key: key => typed.handle.handleKeyDown?.(key) ?? "pass", submit: () => { sent++; }, cycle() {} });
	const press = (shiftKey: boolean) => { let prevented = false; capturePluginQuestionKey({ key: "Enter", shiftKey, target: box, preventDefault() { prevented = true; } } as unknown as KeyboardEvent); return prevented; };
	assert.equal(press(true), false, "Shift+Enter keeps the native new line");
	assert.equal(sent, 0);
	assert.equal(press(false), true);
	assert.equal(sent, 1, "Enter sends");
	release();
	typed.handle.dispose();

	for (const payload of [{ form: "hear_type", target: [{ id: 1 }], audio: { text: spoken, language: "zh" } },
		{ form: "hear_type", target: [{ id: 1 }], dialogue: { language: "zh", speakers: [{ role: "Waiter", voiceId: "v1" }, { role: "Guest", voiceId: "v2" }], lines: [{ speaker: "Waiter", text: "您要什么？" }, { speaker: "Guest", text: spoken }] } }]) {
		const heard = mount(payload);
		assert.ok(heard.container.querySelector("[data-testid=listening-audio]"), "the player sits in the editor");
		assert.ok(!heard.container.textContent!.includes(spoken), "the spoken text is never shown while the drill is open");
		assert.ok(!heard.container.textContent!.includes("您要什么"));
		// The open drill asks for its clip at once ("Preparing audio…"); here that fails quietly and the gate shows.
		assert.match(heard.container.textContent!, /Preparing audio…/);
		for (let i = 0; i < 10; i++) await new Promise(resolve => setTimeout(resolve, 0));
		assert.match(heard.container.textContent!, /Submit unlocks after you listen all the way through once\./);
		const area = heard.container.querySelector("textarea")!;
		area.value = "一碗"; area.dispatchEvent(new window.Event("input"));
		assert.equal(heard.states.at(-1).status, "unready", "locked until one full playback");
		(heard.container.querySelector("button.lh-dont-know") as HTMLButtonElement).click();
		assert.deepEqual(heard.states.at(-1), { status: "unready", value: { status: "answered", dontKnow: true, playbackRates: [] } }, "I don't know waits for one full playback too");
		heard.handle.dispose();

		const submitted = document.createElement("div"), footer = document.createElement("div");
		renderer.mountSubmitted(submitted, { chatId: "c1", problemId: "p9", contractVersion: 1, signal: new AbortController().signal, footerContainer: footer,
			input: { statement: "?", mode: "recall", modelSolution: spoken, payload }, submission: { status: "answered", text: "一碗", playbackRates: [1] } });
		assert.match(submitted.textContent!, /一碗/);
		assert.ok(footer.querySelector("[data-testid=listening-audio]"), "replay without a transcript");
		assert.ok(!(submitted.textContent! + footer.textContent!).includes(spoken), "the transcript comes with the conclusion, from modelSolution");
	}
});

test("the story relay card shows the story so far with the learner's lines marked, the cue above the box, and the start only after the press", async () => {
	const { activate } = await import("../plugins/language-learning/src/main.ts");
	const renderers = new Map<string, any>();
	const ctx = makeCtx({ registerProblemRenderer: collect(renderers) });
	await activate(ctx as never);
	const renderer = versioned(renderers, "story_relay");
	const payload = { target: [{ id: 1 }], form: "write_cued", cue: "to recommend", story: [{ by: "tutor", text: "周六早上，小明去了北京。" }, { by: "learner", text: "下午他去逛了公园。" }],
		line: "晚上他饿了。", start: "朋友给他" };
	const container = document.createElement("div");
	const states: any[] = [];
	const handle = renderer.mountSubmissionEditor(container, { chatId: "c1", problemId: "p1", contractVersion: 1, signal: new AbortController().signal, active: true, submission: { status: "empty" },
		input: { statement: "Continue the story.", mode: "recall", modelSolution: "朋友给他推荐了一家饭馆。", payload }, onChange: (state: unknown) => states.push(state) });
	const lines = [...container.querySelectorAll("ol li")];
	assert.deepEqual(lines.map(li => li.getAttribute("data-by")), ["tutor", "learner", "tutor"]);
	assert.match(lines[1]!.textContent!, /^Your sentence下午他去逛了公园。$/);
	assert.match(lines[0]!.textContent!, /^The tutor's sentence周六早上，小明去了北京。$/, "every line is named for screen readers");
	assert.equal(container.querySelector(".lh-story__legend")!.textContent, "YoursThe tutor wrote it");
	assert.equal(container.querySelector(".lh-story__cue")!.textContent, "Your sentence must use the word for: to recommend");
	const box = container.querySelector("textarea")!;
	assert.ok(container.querySelector(".lh-story__cue")!.compareDocumentPosition(box) & 4, "the cue sits above the box");
	assert.ok(!container.textContent!.includes("朋友给他"), "the start is hidden before the press");
	const start = [...container.querySelectorAll("button")].find(b => b.textContent === "Give me a start") as HTMLButtonElement;
	start.click();
	assert.equal(box.value, "朋友给他");
	assert.deepEqual(states.at(-1), { status: "ready", value: { status: "answered", text: "朋友给他", startShown: true } });
	handle.dispose();
});

test("the hinge reading card keeps the text on screen with pronunciation hidden until the toggle, shows the repository's meaning of a saved word and the tutor's of another, and the next question when the card turns active again", async () => {
	const { activate } = await import("../plugins/language-learning/src/main.ts");
	const renderers = new Map<string, any>();
	let answered: string[] = [];
	const calls: string[] = [];
	const ctx = makeCtx({
		registerProblemRenderer: collect(renderers),
		async call(op: string) {
			calls.push(op);
			if (op === "practice-progress") return { answered, spans: [{ sentence: 1, tokens: [1] }, { sentence: 1, tokens: [3] }, { sentence: 2, tokens: [1] }] };
			if (op === "word-meanings") return { words: { Wohnung: { itemId: 1, meaning: "flat (saved)" } } };
			return defaultCall(op);
		},
	});
	await activate(ctx as never);
	const renderer = versioned(renderers, "hinge_reading");
	const word = (w: string, pronunciation: string, meaning: string) => ({ w, pronunciation, meaning });
	const payload = { target: [{ id: 1 }, { id: 2 }, { id: 3 }], language: "de",
		text: [[word("Die", "di", "the"), word("Wohnung", "VO-nung", "flat"), word("ist", "ist", "is"), word("klein", "klain", "small"), { w: "." }],
			[word("Der", "der", "the"), word("Nachbar", "NAKH-bar", "neighbour"), word("hilft", "hilft", "helps"), { w: "." }]],
		questions: [
			{ sentence: 1, question: "What is small?", options: [{ label: "The flat" }, { label: "The house" }], correctAnswer: "The flat" },
			{ sentence: 1, question: "How is it?", options: [{ label: "Small" }, { label: "Big" }], correctAnswer: "Small" },
			{ sentence: 2, question: "Who helps?", options: [{ label: "The neighbour" }, { label: "The cousin" }], correctAnswer: "The neighbour" },
		] };
	const container = document.createElement("div");
	document.body.append(container);
	const states: any[] = [];
	const handle = renderer.mountSubmissionEditor(container, { chatId: "c1", problemId: "p1", contractVersion: 1, signal: new AbortController().signal, active: true, submission: { status: "empty" },
		input: { statement: "Read the text.", mode: "recall", modelSolution: "x", payload }, onChange: (state: unknown) => states.push(state) });
	await new Promise(resolve => setTimeout(resolve, 0));
	const text = container.querySelector(".lh-hinge__text")!;
	assert.equal(text.getAttribute("data-pronunciation"), "hidden", "pronunciation hidden at first");
	const toggle = container.querySelector<HTMLButtonElement>(".lh-hinge__toggle")!;
	toggle.click();
	assert.equal(text.getAttribute("data-pronunciation"), "shown");
	assert.equal(toggle.textContent, "Hide pronunciation");
	const words = [...container.querySelectorAll<HTMLButtonElement>("button.lh-hinge__word")];
	assert.equal(words.length, 7);
	words.find(b => b.dataset.word === "Wohnung")!.click();
	assert.match(container.querySelector(".lh-hinge__lookup")!.textContent!, /^Wohnung · VO-nung · flat \(saved\)You looked up Wohnung\. Its question is now helped\.$/, "the repository's meaning");
	words.find(b => b.dataset.word === "Nachbar")!.click();
	assert.equal(container.querySelector(".lh-hinge__lookup")!.textContent, "Nachbar · NAKH-bar · neighbourYou looked up Nachbar. Its question is now helped.", "the tutor's meaning; Nachbar is question 3's word where practice-progress places it, so the tap helps that question");
	assert.equal(container.querySelector(".lh-hinge__qhead")!.textContent, "Question 1 of 3");
	const radio = [...container.querySelectorAll<HTMLInputElement>("input[type=radio]")].find(r => r.value === "The flat")!;
	radio.checked = true; radio.dispatchEvent(new window.Event("change"));
	assert.deepEqual(states.at(-1), { status: "ready", value: { status: "answered", question: 1, choice: "The flat", tapped: ["Wohnung", "Nachbar"] } });
	handle.update({ active: false, submission: states.at(-1) });
	answered = ["1"];
	handle.update({ active: true, submission: states.at(-1) });
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.equal(container.querySelector(".lh-hinge__qhead")!.textContent, "Question 2 of 3", "the next question when the card turns active again");
	assert.ok(container.querySelector(".lh-hinge__text"), "the text stays");
	assert.deepEqual([...container.querySelectorAll(".lh-hinge__text [data-lit=true] .lh-hinge__w")].map(node => node.textContent), ["Wohnung"], "the answered question's word is lit");
	assert.equal(container.querySelectorAll(".lh-hinge__done").length, 0, "no rows of earlier questions");
	assert.equal(calls.filter(op => op === "practice-progress").length, 2);
	handle.dispose();

	// The submitted card shows the result at once, then the sentence with the word lit and its line.
	const card = document.createElement("div");
	document.body.append(card);
	const unmount = renderer.mountSubmitted(card, { chatId: "c1", problemId: "p1", contractVersion: 1, signal: new AbortController().signal,
		input: { statement: "Read the text.", mode: "recall", modelSolution: "x", payload }, submission: { status: "answered", question: 1, choice: "The house", tapped: ["Wohnung"] },
		processing: { result: { question: 1, word: "Wohnung", correct: false, lookedUp: true } } });
	assert.equal(card.querySelector(".lh-hinge__result")!.textContent, "Not quite. The answer is The flat.", "at once, before any call answers");
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.equal(card.querySelector(".lh-hinge__option[data-pick=true]")!.getAttribute("data-right"), "false");
	assert.equal(card.querySelector(".lh-hinge__option[data-right=true] .lh-listening-option__label")!.textContent, "The flat");
	assert.deepEqual([...card.querySelectorAll(".lh-hinge__tok[data-lit=true]")].map(node => node.textContent), ["Wohnung"]);
	assert.equal(card.querySelector(".lh-hinge__wordline")!.textContent, "Wohnung · VO-nung · flat (saved)");
	assert.equal(card.querySelector(".lh-result-later")!.textContent, "Wohnung comes back later.");
	unmount();
	assert.equal(card.children.length, 0);
});

test("the dictogloss card points to Your thinking for notes, has no 0.75× button, never shows the passage before Show text, and keeps the rebuild box closed until the second listen ends", async () => {
	const { activate } = await import("../plugins/language-learning/src/main.ts");
	const renderers = new Map<string, any>();
	let listens = 0;
	let looks = 0;
	let notify: (event: { topic: string }) => void = () => {};
	let results: unknown = { answers: [] };
	const ctx = makeCtx({
		registerProblemRenderer: collect(renderers),
		async call(op: string) {
			if (op === "dictogloss-listens") return { listens };
			if (op === "practice-results") { looks++; return results; }
			return defaultCall(op);
		},
		onNotification: (listener: (event: { topic: string }) => void) => { notify = listener; return () => {}; },
		onAppEvent: () => () => {},
	});
	await activate(ctx as never);
	const renderer = versioned(renderers, "dictogloss");
	const passage = "上周我和朋友去了上海。我们参观了博物馆。";
	const mount = () => {
		const container = document.createElement("div");
		document.body.append(container);
		const states: any[] = [];
		const handle = renderer.mountSubmissionEditor(container, { chatId: "c1", problemId: `p-${listens}`, contractVersion: 1, signal: new AbortController().signal, active: true, submission: { status: "empty" },
			input: { statement: "Listen twice.", mode: "recall", modelSolution: passage, payload: { target: [{ id: 1 }], passage: { text: passage, language: "zh" } } }, onChange: (state: unknown) => states.push(state) });
		return { container, states, handle };
	};
	const fresh = mount();
	await flush();
	assert.match(fresh.container.textContent!, /Take notes in Your thinking below while you listen\. Notes are never judged\./);
	assert.ok(![...fresh.container.querySelectorAll("button")].some(b => b.textContent!.includes("0.75")), "no 0.75× button");
	assert.ok(!fresh.container.textContent!.includes("上海") && !fresh.container.textContent!.includes("博物馆"), "the passage is not on the page");
	assert.equal(fresh.container.querySelector("textarea")!.disabled, true, "closed before the second listen");
	const show = [...fresh.container.querySelectorAll("button")].find(b => b.textContent === "Show text") as HTMLButtonElement;
	show.click();
	assert.ok(fresh.container.textContent!.includes(passage), "the passage after Show text");
	assert.deepEqual(fresh.states.at(-1), { status: "ready", value: { status: "text_shown", listens: 0 } });
	fresh.handle.dispose();
	listens = 2;
	const spent = mount();
	await flush();
	assert.equal(spent.container.querySelector("textarea")!.disabled, false, "open once both listens are spent");
	assert.ok(!spent.container.textContent!.includes("上海"));
	spent.handle.dispose();

	// The submitted card shows the passage beside the rebuild and Checking…, never a colour before the
	// answer is checked, and fills in on the plugin's changed notice.
	const rebuild = { status: "answered", rebuild: "我们参观了博物馆。", listens: 2 };
	const spans = [[{ start: 16, end: 19 }]];
	results = { answers: [{ submission: rebuild, state: "checking", dismissed: false, passageSpans: spans, rebuildSpans: [[]], words: [{ form: "博物馆", meaning: "museum", result: "checking", owes: false }] }] };
	const card = document.createElement("div");
	document.body.append(card);
	const unmount = renderer.mountSubmitted(card, { chatId: "c1", problemId: "p-2", contractVersion: 1, signal: new AbortController().signal, headerContainer: document.createElement("div"),
		input: { statement: "Listen twice.", mode: "recall", modelSolution: passage, payload: { target: [{ id: 1 }], passage: { text: passage, language: "zh" } } }, submission: rebuild });
	await flush();
	assert.equal(card.querySelector(".lh-dictogloss__state")!.textContent, "Checking…");
	assert.ok(card.textContent!.includes(passage), "the passage beside the rebuild");
	assert.deepEqual([...card.querySelectorAll("[data-result]")].map(node => node.getAttribute("data-result")), ["checking", "checking"], "no colour before the check");
	results = { answers: [{ submission: rebuild, state: "checked", dismissed: false, passageSpans: spans, rebuildSpans: [[{ start: 5, end: 8 }]], words: [{ form: "博物馆", pronunciation: "bówùguǎn", meaning: "museum", result: "right", owes: false }] }] };
	notify({ topic: "changed" });
	await flush();
	assert.equal(looks, 2);
	assert.equal(card.querySelector(".lh-dictogloss__counts")!.textContent, "1 right");
	assert.equal(card.querySelector(".lh-dictogloss__word")!.textContent, "博物馆 · bówùguǎn · museumRight");
	unmount();
	assert.equal(card.children.length, 0);
});

test("the typed task's card: the kind's label, a text box with I don't know, and the answered parts with no mark", async () => {
	const { activate } = await import("../plugins/language-learning/src/main.ts");
	const renderers = new Map<string, any>();
	const markdown = (root: HTMLElement, props: { text: string }) => { root.textContent = props.text; return widget(); };
	const ctx = makeCtx({
		registerQuestionRenderer: collect(renderers),
		ui: { ...defaultUi, mountMarkdown: markdown },
	});
	await activate(ctx as never);
	const renderer = versioned(renderers, "typed");
	const payload = { kind: "construction", target: [{ id: 1 }], correctAnswer: "我要一碗米饭。", alsoAccepted: ["我想要一碗米饭。"], explanation: "一碗: one bowl." };
	const base = { chatId: "c1", questionId: "q1", contractVersion: 1, variant: "teach", signal: new AbortController().signal, input: { question: "Order a bowl of rice.", type: "check", nodeId: "n1", payload } };

	const question = document.createElement("div");
	renderer.mountQuestion(question, base);
	assert.equal(question.querySelector(".lh-typed-kind")!.textContent, "Sentence construction");
	assert.match(question.textContent!, /Order a bowl of rice\./);
	assert.ok(!question.textContent!.includes("我要一碗米饭"), "the answer stays hidden while open");

	const editor = document.createElement("div");
	const states: any[] = [];
	const handle = renderer.mountAnswerEditor(editor, { ...base, active: true, answer: { status: "empty" }, onChange: (state: unknown) => states.push(state) });
	const box = editor.querySelector("textarea")!;
	assert.equal(box.placeholder, "Type your answer…");
	const button = [...editor.querySelectorAll("button")].find(b => b.textContent === "I don't know")!;
	assert.ok(button, "an I don't know button");
	box.value = "我要米饭"; box.dispatchEvent(new window.Event("input"));
	assert.deepEqual(states.at(-1), { status: "ready", value: { text: "我要米饭" } });
	button.dispatchEvent(new window.Event("click"));
	assert.deepEqual(states.at(-1), { status: "ready", value: { dontKnow: true } });
	assert.equal(button.getAttribute("aria-pressed"), "true");
	assert.equal(box.disabled, true, "the box is locked while I don't know is pressed");
	button.dispatchEvent(new window.Event("click"));
	assert.deepEqual(states.at(-1), { status: "ready", value: { text: "我要米饭" } }, "pressing again brings the text back");
	handle.dispose();
	assert.equal(editor.children.length, 0);

	const answered = document.createElement("div");
	renderer.mountAnswered(answered, { ...base, answer: { text: "我要米饭" } });
	const text = answered.textContent!;
	for (const part of ["“我要米饭”", "The answer: 我要一碗米饭。", "Also accepted: 我想要一碗米饭。", "Why: 一碗: one bowl."]) assert.ok(text.includes(part), part);
	assert.ok(text.indexOf("The answer") < text.indexOf("Also accepted") && text.indexOf("Also accepted") < text.indexOf("Why"));
	assert.ok(!/correct|incorrect|✓|✗/.test(text), "no right or wrong mark");
	const plain = document.createElement("div");
	renderer.mountAnswered(plain, { ...base, input: { ...base.input, payload: { ...payload, alsoAccepted: undefined } }, answer: { dontKnow: true } });
	assert.ok(plain.textContent!.includes("I don't know"));
	assert.ok(!plain.textContent!.includes("Also accepted"), "no Also accepted line without other answers");
});

test("the lesson summary card: three sections, the first 8 words then Show all N, play buttons only while speech is ready", async () => {
	const { activate } = await import("../plugins/language-learning/src/main.ts");
	const tools = new Map<string, any>();
	let status: unknown = speechStatus;
	const ctx = makeCtx({
		registerToolRenderer: (renderer: { toolName: string }) => { tools.set(renderer.toolName, renderer); return () => {}; },
		async call(op: string) { return op === "get-status" ? status : defaultCall(op); },
	});
	await activate(ctx as never);
	const renderer = tools.get("lesson_summary");
	const input = {
		words: Array.from({ length: 10 }, (_, i) => ({ form: `字${i}`, reading: `zì${i}`, meaning: `word ${i}` })),
		patterns: [{ pattern: "我要 + X: I'd like X", example: "我要一碗米饭。", reading: "Wǒ yào yì wǎn mǐfàn.", meaning: "I'd like a bowl of rice." }],
		outcomes: ["Order a bowl of rice"],
	};
	const mount = async () => {
		const container = document.createElement("div");
		document.body.append(container);
		const dispose = renderer.mount(container, { toolName: "lesson_summary", toolCallId: "s1", input, state: "output-available", output: { language: "zh" }, signal: new AbortController().signal });
		await flush();
		return { container, dispose };
	};
	const off = await mount();
	const text = off.container.textContent!;
	for (const part of ["Lesson summary", "New words", "Patterns", "You can now", "我要 + X: I'd like X", "我要一碗米饭。", "Order a bowl of rice"]) assert.ok(text.includes(part), part);
	assert.equal(off.container.querySelectorAll(".lh-summary__word").length, 8, "the first 8 words");
	const more = off.container.querySelector(".lh-summary__more") as HTMLButtonElement;
	assert.equal(more.textContent, "Show all 10");
	more.dispatchEvent(new window.Event("click"));
	assert.equal(off.container.querySelectorAll(".lh-summary__word").length, 10, "all after Show all");
	assert.equal(off.container.querySelector(".lh-summary__more"), null);
	assert.equal(off.container.querySelectorAll("[data-testid=listening-audio]").length, 0, "no play buttons while speech is not ready");
	off.dispose();
	assert.equal(off.container.children.length, 0);

	status = { ...speechStatus, ready: true, model: { id: "m", label: "M", maxTextLength: 100, languages: ["zh"] } };
	const on = await mount();
	assert.equal(on.container.querySelectorAll("[data-testid=listening-audio]").length, 9, "one per shown word and one per pattern example");
	on.dispose();

	const refused = document.createElement("div");
	renderer.mount(refused, { toolName: "lesson_summary", toolCallId: "s2", input, state: "output-error", errorText: "These plan steps were never reached", signal: new AbortController().signal });
	assert.equal(refused.children.length, 0, "a refused call draws no card");
});

test("an Arabic hinge text and an Arabic story run right to left, through the registered renderers", async () => {
	const { activate } = await import("../plugins/language-learning/src/main.ts");
	const renderers = new Map<string, any>();
	const ctx = makeCtx({
		registerProblemRenderer: collect(renderers),
		async call(op: string) {
			if (op === "practice-progress") return { answered: [], spans: [{ sentence: 1, tokens: [1] }] };
			if (op === "word-meanings") return { words: {} };
			return defaultCall(op);
		},
	});
	await activate(ctx as never);
	const word = (w: string) => ({ w, pronunciation: "x", meaning: "m" });
	const hinge = { target: [{ form: "كتاب", meaning: "book" }], language: "ar", text: [[word("عندي"), word("كتاب"), { w: "." }]],
		questions: [{ sentence: 1, question: "What do I have?", options: [{ label: "كتاب" }, { label: "A pen" }], correctAnswer: "كتاب" }] };
	const hingeBox = document.createElement("div");
	const hingeHandle = renderers.get("hinge_reading").mountSubmissionEditor(hingeBox, { chatId: "c1", problemId: "p1", contractVersion: 1, signal: new AbortController().signal, active: true,
		submission: { status: "empty" }, input: { statement: "Read.", mode: "recall", modelSolution: "x", payload: hinge }, onChange() {} });
	await flush();
	const text = hingeBox.querySelector(".lh-hinge__text")!;
	assert.deepEqual([text.getAttribute("lang"), text.getAttribute("dir")], ["ar", "rtl"], "the flex row of words follows the text");
	// An option label in Arabic letters carries the language; an English one only its own direction.
	assert.deepEqual([...hingeBox.querySelectorAll(".lh-listening-option span")].map(node => [node.textContent, node.getAttribute("lang"), node.getAttribute("dir")]).sort(),
		[["A pen", null, "auto"], ["كتاب", "ar", "auto"]]);
	hingeHandle.dispose();
	const story = { target: [{ form: "كتاب" }], form: "own_sentence", cue: "كتاب", story: [{ by: "tutor", text: "ذهب أحمد إلى السوق." }], line: "ثم عاد إلى البيت.", start: "قرأ" };
	const storyBox = document.createElement("div");
	const storyHandle = renderers.get("story_relay").mountSubmissionEditor(storyBox, { chatId: "c1", problemId: "p2", contractVersion: 1, signal: new AbortController().signal, active: true,
		submission: { status: "empty" }, input: { statement: "Go on.", mode: "recall", modelSolution: "x", payload: story }, onChange() {} });
	assert.equal(storyBox.querySelector(".lh-story__text")!.getAttribute("dir"), "rtl", "the story's lines follow the story");
	storyHandle.dispose();
});
