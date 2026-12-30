import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot } from "react-dom/client";
import { createPluginUiStore, PluginUiHost } from "../components/plugin-ui-host";
import { applyExpandByDefault, toggleAllDisclosures } from "../components/disclosure-store";
import { InteractionLayersProvider } from "../components/interaction-layers";
import { installModalDom } from "./modal-dom";
import { chooseDropdown, dropdownMenu } from "./helpers/dropdown.ts";
import type { PluginUi, PluginWidgetOptions, PluginUiContent, PluginChoiceOption } from "../src/core/plugin-ui";

async function fixture(run: (f: { ui: PluginUi; target: HTMLElement; options: PluginWidgetOptions; errors: unknown[]; store: ReturnType<typeof createPluginUiStore> }) => Promise<void>, strict = true) {
	const dom = parseHTML("<html><body><div id='root'></div><div id='target'></div><button id='outside'>Outside</button></body></html>");
	const values = { React, window: dom.window, self: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element, IS_REACT_ACT_ENVIRONMENT: true };
	const saved = new Map(Object.keys(values).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, values);
	const restore = installModalDom(dom), scope = new AbortController(), lifetime = new AbortController();
	Object.assign(dom.window, { getSelection: () => ({ anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0 }) });
	const store = createPluginUiStore(), errors: unknown[] = [], ui = store.createUi({ signal: lifetime.signal, onError: error => errors.push(error) });
	const root = createRoot(document.getElementById("root")!), target = document.getElementById("target")!;
	try {
		const Mode = strict ? React.StrictMode : React.Fragment;
		await act(async () => root.render(<Mode><InteractionLayersProvider><PluginUiHost store={store} /></InteractionLayersProvider></Mode>));
		await run({ ui, target, options: { signal: scope.signal }, errors, store });
	} finally {
		await act(async () => { scope.abort(); lifetime.abort(); root.unmount(); });
		await new Promise(resolve => setTimeout(resolve, 5)); restore();
		for (const [key, descriptor] of saved) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
	}
}
async function mounted<T>(mount: () => T): Promise<T> { let value!: T; await act(async () => { value = mount(); }); return value; }
function slot(target: HTMLElement) { const result = document.createElement("div"); target.append(result); return result; }
function key(target: Element, value: string, other = {}) {
	const event = Object.assign(new window.Event("keydown", { cancelable: true, bubbles: true }), { key: value, ...other });
	target.dispatchEvent(event); return event;
}

test("all standalone mounts render shared native semantics, explicit acknowledgement, latest callbacks and scoped focus", () => fixture(async ({ ui, target, options, errors }) => {
	const toggleSlot = slot(target), selectSlot = slot(target), segmentSlot = slot(target), sliderSlot = slot(target), checkboxSlot = slot(target), textSlot = slot(target), numberSlot = slot(target), textareaSlot = slot(target);
	const values: unknown[] = [], error = Error("callback rejected");
	const choices = [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta", disabled: true }, { value: "c", label: "Gamma" }];
	const { toggle, select, segment, slider, checkbox, input, number, textarea } = await mounted(() => ({
		toggle: ui.mountToggle(toggleSlot, { label: "Toggle", checked: false, onChange: value => { values.push(value); } }, options),
		select: ui.mountSelect(selectSlot, { label: "Select", value: "a", options: choices, onChange: value => { values.push(value); } }, options),
		segment: ui.mountSegmentedControl(segmentSlot, { label: "Segment", value: "a", options: choices, onChange: value => { values.push(value); } }, options),
		slider: ui.mountSlider(sliderSlot, { label: "Amount", value: 2, min: 0, max: 4, display: "two", onChange: value => { values.push(value); } }, options),
		checkbox: ui.mountCheckbox(checkboxSlot, { label: "Mixed", checked: false, indeterminate: true, onChange: value => { values.push(value); } }, options),
		input: ui.mountInput(textSlot, { label: "Text", value: " exact ", onChange() {} }, options),
		number: ui.mountInput(numberSlot, { label: "Number", value: "0", type: "number", min: -1, max: 10, step: 0.5, onChange() {} }, options),
		textarea: ui.mountTextarea(textareaSlot, { label: "Note", value: "a\nb", rows: 3, onChange() {} }, options),
	}));
	const button = toggleSlot.querySelector<HTMLButtonElement>('button[role="switch"]')!;
	const radios = [...segmentSlot.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
	const check = checkboxSlot.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
	assert.equal(button.getAttribute("aria-checked"), "false");
	const dropdown = selectSlot.querySelector<HTMLButtonElement>('button[data-thin-select]')!;
	assert.equal(selectSlot.querySelector("select"), null);
	await act(async () => dropdown.click());
	assert.equal(dropdownMenu(dropdown).querySelector<HTMLButtonElement>('[value="b"]')?.disabled, true);
	await act(async () => dropdown.click());
	assert.equal(radios[1]!.disabled, true);
	assert.equal(sliderSlot.querySelector('input[type="range"]')?.getAttribute("aria-label"), "Amount"); assert.match(sliderSlot.textContent!, /two/);
	assert.equal(check.indeterminate, true);
	assert.equal(textSlot.querySelector('input[data-slot="input"]')?.getAttribute("value"), " exact ");
	assert.equal(numberSlot.querySelector('input[type="number"]')?.getAttribute("step"), "0.5");
	assert.equal(textareaSlot.querySelector('textarea[data-slot="textarea"]')?.getAttribute("rows"), "3");
	await act(async () => button.click());
	assert.deepEqual([...values], [true]); assert.equal(button.getAttribute("aria-checked"), "false", "the callback does not change controlled props");
	await act(async () => toggle.update({ checked: true, onChange: async () => { throw error; } }));
	assert.equal(button.getAttribute("aria-checked"), "true"); await act(async () => button.click()); assert.deepEqual(errors, [error]);
	await act(async () => segment.focus()); assert.equal(document.activeElement, radios[0]);
	await act(async () => { assert.equal(key(radios[0]!, "ArrowRight").defaultPrevented, true); });
	assert.equal(document.activeElement, radios[2]); assert.deepEqual([...values], [true, "c"]); assert.equal(radios[0]!.getAttribute("aria-checked"), "true");
	await act(async () => segment.update({ value: "c" })); assert.equal(radios[2]!.getAttribute("aria-checked"), "true");
	await act(async () => select.update({ onChange: value => { values.push(`next:${value}`); } }));
	await chooseDropdown(dropdown, "c"); assert.deepEqual(values, [true, "c", "next:c"]);
	assert.equal(dropdown.firstElementChild?.textContent, "Alpha", "a proposal does not accept itself");
	await act(async () => select.update({ value: "c" })); assert.equal(dropdown.firstElementChild?.textContent, "Gamma");
	await chooseDropdown(dropdown, "c"); assert.deepEqual(values, [true, "c", "next:c"], "selecting the current value is a no-op");
	for (const [handle, node] of [[toggle, button], [select, selectSlot.querySelector("button[data-thin-select]")], [slider, sliderSlot.querySelector("input")], [checkbox, check], [input, textSlot.querySelector("input")], [number, numberSlot.querySelector("input")], [textarea, textareaSlot.querySelector("textarea")]] as const) {
		await act(async () => handle.focus()); assert.equal(document.activeElement, node);
	}
	const outside = document.getElementById("outside")!; outside.focus(); target.setAttribute("inert", "");
	input.focus(); assert.equal(document.activeElement, outside); target.removeAttribute("inert");
	await act(async () => {
		toggle.update({ disabled: true }); button.click(); toggle.focus();
		assert.equal(errors.length, 1, "a newly disabled control cannot publish from stale DOM"); assert.ok(document.activeElement === outside);
		input.update({ disabled: true }); input.focus(); assert.ok(document.activeElement === outside);
	});
	await act(async () => input.dispose()); input.focus(); assert.equal(document.activeElement, outside); assert.equal(textSlot.children.length, 0);
}));

test("schema dropdowns ignore extra option metadata and return focus from the open menu on Tab", () => fixture(async ({ ui, target, options }) => {
	const choices = [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta", disabled: true }];
	const changes: string[] = [];
	await mounted(() => ui.mountSettingsRows(target, { rows: [{ type: "dropdown", key: "schema", label: "Schema", value: "a", options: choices, onChange: value => { changes.push(value); } }] }, options));
	const trigger = target.querySelector<HTMLButtonElement>("button[data-thin-select]")!;
	await chooseDropdown(trigger, "b");
	assert.deepEqual(changes, ["b"], "the schema only interprets value and label");
	for (const shiftKey of [false, true]) {
		await act(async () => trigger.click());
		const menu = dropdownMenu(trigger);
		await act(async () => { key(menu, "ArrowDown"); });
		assert.equal(document.activeElement?.getAttribute("role"), "menuitemradio");
		await act(async () => { assert.equal(key(document.activeElement!, "Tab", { shiftKey }).defaultPrevented, true); });
		assert.equal(menu.isConnected, false);
		assert.equal(document.activeElement, trigger);
	}
}));

test("option selection stays controlled by stable keys, uses local walking, and paints explicit answer states", () => fixture(async ({ ui, target, options }) => {
	const chosen: (readonly string[])[] = [];
	const rows = [{ key: "a", label: "Alpha", letter: "A" }, { key: "b", label: "Beta", disabled: true }, { key: "c", label: "Gamma", markdown: "[Link](https://example.test) **math**", description: "Details" }];
	const live = slot(target), answered = slot(target);
	const handle = await mounted(() => ui.mountOptionList(live, { label: "Choices", mode: "single", options: rows, selected: ["a"], onChange: value => { chosen.push(value); } }, options));
	await mounted(() => ui.mountAnsweredOptions(answered, { label: "Result", options: [
		{ key: "a", label: "selected right", letter: "A", correct: true, selected: true }, { key: "b", label: "selected wrong", correct: false, selected: true },
		{ key: "c", label: "unselected right", correct: true, selected: false }, { key: "d", label: "unselected wrong", correct: false, selected: false },
		{ key: "e", label: "ungraded selected", selected: true, description: "Feedback detail" }, { key: "f", label: "ungraded unselected", selected: false },
	] }, options));
	const [a, b, c] = [...live.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
	assert.equal(a!.getAttribute("aria-checked"), "true"); assert.equal(b!.disabled, true);
	assert.equal(c!.querySelector("a"), null, "markdown links inside an option are passive presentation"); assert.match(c!.textContent!, /Link.*math/s);
	const description = document.getElementById(c!.getAttribute("aria-describedby")!);
	assert.equal(description?.textContent, "Details"); assert.equal(description?.closest("[inert]"), null);
	assert.deepEqual([a, b, c].map(row => row!.getAttribute("aria-label")), ["A Alpha", "Beta", "Gamma"], "a letter is part of the name, as on the app's own rows");
	handle.focus(); assert.equal(document.activeElement, a);
	await act(async () => { assert.equal(key(a!, "ArrowDown").defaultPrevented, true); }); assert.equal(document.activeElement, c); assert.deepEqual(chosen, []);
	assert.equal(key(c!, "Enter").defaultPrevented, false, "the editor/host retains Enter ownership");
	assert.equal(key(c!, "ArrowUp", { isComposing: true }).defaultPrevented, false); assert.equal(document.activeElement, c);
	await act(async () => c!.click()); assert.deepEqual(chosen, [["c"]]); assert.equal(a!.getAttribute("aria-checked"), "true");
	await act(async () => handle.update({ selected: ["c"], options: [rows[2]!, rows[0]!, rows[1]!] })); assert.equal(live.querySelector('[aria-label="Gamma"]'), c); assert.equal(c!.getAttribute("aria-checked"), "true");
	await act(async () => handle.update({ mode: "multiple", selected: ["a", "c"] })); await act(async () => c!.click()); assert.deepEqual(chosen.at(-1), ["a"]);
	const resultRows = [...answered.querySelectorAll<HTMLElement>('[role="listitem"]')];
	assert.deepEqual(resultRows.map(row => row.querySelector('[data-mark]')?.getAttribute("data-mark") ?? null), ["check", "x", "check", null, null, null]);
	assert.match(resultRows[0]!.className, /border-success\/60 bg-success\/10/); assert.match(resultRows[1]!.className, /border-error\/60 bg-error\/10/);
	assert.match(resultRows[2]!.className, /border-success\/40/); assert.match(resultRows[4]!.className, /border-primary bg-accent/);
	assert.equal(resultRows[0]!.getAttribute("aria-label"), "A selected right, selected, correct option");
	assert.equal(resultRows[2]!.getAttribute("aria-label"), "unselected right, not selected, correct option");
	const feedbackDetail = document.getElementById(resultRows[4]!.getAttribute("aria-describedby")!);
	assert.equal(feedbackDetail?.textContent, "Feedback detail"); assert.equal(feedbackDetail?.closest("[inert]"), null);
}));

for (const mode of ["single", "multiple"] as const) test(`the "I don't know" row is the app's own dashed row and stays exclusive (${mode})`, () => fixture(async ({ ui, target, options }) => {
	const chosen: (readonly string[])[] = [];
	const rows: PluginChoiceOption[] = [{ key: "a", label: "Alpha" }, { key: "b", label: "Beta" }, { key: "idk", label: "I don't know", dontKnow: true }];
	const handle = await mounted(() => ui.mountOptionList(target, { label: "Choices", mode, options: rows, selected: ["a"], onChange: value => { chosen.push(value); handle.update({ selected: value }); } }, options));
	const [a, b, idk] = [...target.querySelectorAll<HTMLButtonElement>("button[data-plugin-choice]")];
	assert.match(idk!.className, /border-dashed/); assert.equal(idk!.textContent, "I don't know"); assert.equal(idk!.getAttribute("aria-pressed"), "false");
	b!.focus(); await act(async () => { key(b!, "ArrowDown"); }); assert.equal(document.activeElement, idk);
	for (const button of [idk, idk, idk, b]) await act(async () => button!.click());
	assert.deepEqual(chosen, [["idk"], [], ["idk"], ["b"]]);
	await act(async () => a!.click()); assert.deepEqual(chosen.at(-1), mode === "single" ? ["a"] : ["b", "a"]);
	const rejects = (props: object) => assert.throws(() => handle.update(props), TypeError);
	rejects({ options: [rows[2]!, rows[0]!, rows[1]!] });
	rejects({ options: [rows[0]!, rows[1]!, { ...rows[2]!, key: "x" }, rows[2]!] });
	rejects({ options: [...rows.slice(0, 2), { ...rows[2]!, letter: "C" }] });
	rejects({ options: [...rows.slice(0, 2), { ...rows[2]!, dontKnow: false }] });
	rejects({ mode: "multiple", selected: ["a", "idk"] });
}));

test("Why/Answer and Your answer are the app's own, with language and direction on the text only", () => fixture(async ({ ui, target, options }) => {
	const first = slot(target), second = slot(target), typed = slot(target);
	const parts = [{ markdown: "**ذهبتُ**", lang: "ar", dir: "rtl" as const }, { label: "Also accepted", markdown: "رحتُ", lang: "ar", dir: "rtl" as const }, { label: "Why", markdown: "Past tense." }];
	const handle = await mounted(() => ui.mountAnswerDisclosure(first, { label: "Answer", parts }, options));
	await mounted(() => ui.mountAnswerDisclosure(second, { label: "Why", parts: [{ markdown: "Because." }] }, options));
	const answer = await mounted(() => ui.mountLearnerAnswer(typed, { text: " @src/a.ts\nسوق ", lang: "ar", dir: "auto" }, options));
	assert.equal(first.textContent, "Answer"); assert.equal(second.textContent, "Why");
	await act(async () => first.querySelector("button")!.click());
	assert.match(first.textContent!, /^Hide answerAnswer: ذهبتُAlso accepted: رحتُWhy: Past tense\.$/); assert.equal(second.textContent, "Why", "a press opens one section");
	const texts = [...first.querySelectorAll("[lang]")];
	assert.deepEqual(texts.map(node => [node.getAttribute("lang"), node.getAttribute("dir"), node.textContent]), [["ar", "rtl", "ذهبتُ"], ["ar", "rtl", "رحتُ"]]);
	assert.ok(texts[0]!.querySelector('[data-streamdown="strong"], strong'));
	await act(async () => { toggleAllDisclosures("why", false); }); assert.match(second.textContent!, /Because/); assert.match(first.textContent!, /Past tense/);
	await act(async () => { applyExpandByDefault("why", false); }); assert.equal(first.textContent, "Answer"); assert.equal(second.textContent, "Why");
	const rail = typed.querySelector('[data-testid="your-answer"]')!;
	assert.equal(rail.querySelector("[lang]")!.textContent, " @src/a.ts\nسوق ", "exactly the typed text, without file chips");
	assert.equal(rail.querySelector("[lang]")!.getAttribute("dir"), "auto"); assert.equal(rail.hasAttribute("lang"), false); assert.match(rail.textContent!, /^Your answer/);
	await act(async () => answer.update({ text: " \n" })); assert.equal(typed.textContent, "");
	assert.throws(() => handle.update({ parts: [] }), TypeError);
	assert.throws(() => handle.update({ label: "Because" as "Why" }), TypeError);
	assert.throws(() => handle.update({ parts: [{ ...parts[0]!, label: "Answer" }] }), TypeError);
	assert.throws(() => answer.update({ dir: "sideways" as "auto" }), TypeError);
}));

test("confidence uses native geometry and six focused stops; readouts accept historical non-stop percentages", () => fixture(async ({ ui, target, options }) => {
	const values: number[] = [], live = slot(target), staticSlot = slot(target);
	let picker!: ReturnType<PluginUi["mountConfidencePicker"]>, readout!: ReturnType<PluginUi["mountConfidenceReadout"]>;
	await act(async () => {
		picker = ui.mountConfidencePicker(live, { label: "Chance", value: 50, onChange(value) { values.push(value); picker.update({ value }); } }, options);
		readout = ui.mountConfidenceReadout(staticSlot, { label: "Recorded chance", value: 65 }, options);
	});
	const range = live.querySelector<HTMLInputElement>("input")!;
	picker.focus(); assert.equal(document.activeElement, range); assert.equal(range.getAttribute("aria-valuetext"), "50 percent");
	for (const command of ["ArrowRight", "ArrowRight", "End", "Home", "ArrowUp", "ArrowDown"]) await act(async () => { assert.equal(key(range, command).defaultPrevented, true); });
	assert.deepEqual(values, [70, 90, 100, 0, 30, 0]); assert.equal(range.getAttribute("aria-valuetext"), "0 percent");
	assert.ok(live.querySelector('[data-testid="confidence-rail"]')?.className.includes("left-2 right-2"));
	assert.equal(staticSlot.querySelector("input"), null); assert.match(staticSlot.textContent!, /65%/); assert.equal(staticSlot.querySelector('[role="img"]')?.getAttribute("aria-label"), "Recorded chance: 65 percent");
	await act(async () => { picker.update({ disabled: true }); readout.update({ value: 100 }); });
	assert.match(live.textContent!, /—/); assert.equal(range.disabled, true); assert.match(staticSlot.textContent!, /100%/);
}));

test("same-turn focus uses accepted choice identities, order, selection and disabled state before React commits", () => fixture(async ({ ui, target, options }) => {
	const choices = [{ value: "a", label: "A" }, { value: "b", label: "B" }, { value: "c", label: "C" }];
	const segmentSlot = slot(target), listSlot = slot(target); const changes: unknown[] = [];
	const onChange = (value: unknown) => { changes.push(value); };
	const rows = choices.map(choice => ({ key: choice.value, label: choice.label }));
	const { segment, list } = await mounted(() => ({
		segment: ui.mountSegmentedControl(segmentSlot, { label: "Segment", options: choices, value: "a", onChange }, options),
		list: ui.mountOptionList(listSlot, { label: "List", mode: "single", options: rows, selected: ["a"], onChange }, options),
	}));
	const [sa, sb, sc] = [...segmentSlot.querySelectorAll<HTMLButtonElement>("button")];
	const [la, lb, lc] = [...listSlot.querySelectorAll<HTMLButtonElement>("button")];
	await act(async () => {
		segment.update({ options: [choices[2]!, { ...choices[0]!, disabled: true }, choices[1]!] }); segment.focus();
		assert.ok(document.activeElement === sc, "skip newly disabled selection and use latest option order");
		sa!.click(); assert.deepEqual(changes, []);
		segment.update({ options: [choices[1]!, choices[2]!], value: "b" }); segment.focus(); assert.ok(document.activeElement === sb);
		list.update({ options: [rows[2]!, { ...rows[0]!, disabled: true }, rows[1]!] }); list.focus(); assert.ok(document.activeElement === lc);
		la!.click(); assert.deepEqual(changes, []);
		list.update({ options: [rows[1]!, rows[2]!], selected: ["b"] }); list.focus(); assert.ok(document.activeElement === lb);
		list.update({ disabled: true }); lc!.click(); list.focus(); assert.ok(document.activeElement === lb); assert.deepEqual(changes, []);
		segment.update({ disabled: true }); sc!.click(); segment.focus(); assert.ok(document.activeElement === lb); assert.deepEqual(changes, []);
	});
}));

test("a text disclosure looks like the app's Why line but keeps its own label and state", () => fixture(async ({ ui, target, options }) => {
	const text = slot(target), why = slot(target);
	let handle!: ReturnType<PluginUi["mountDisclosure"]>;
	await act(async () => {
		handle = ui.mountDisclosure(text, { label: "The text", appearance: "text", expanded: false, content(node) { node.textContent = "El gato duerme."; },
			onChange(expanded) { handle.update({ expanded, label: expanded ? "Hide the text" : "The text" }); } }, options);
		ui.mountAnswerDisclosure(why, { label: "Why", parts: [{ markdown: "Because." }] }, options);
	});
	const trigger = () => text.querySelector<HTMLButtonElement>("button")!;
	for (const name of why.querySelector("button")!.className.split(" ")) assert.ok(trigger().classList.contains(name), name);
	await act(async () => { toggleAllDisclosures("why", false); });
	assert.equal(text.textContent, "The text", "the Why shortcut leaves it alone");
	handle.focus(); assert.equal(document.activeElement, trigger());
	await act(async () => trigger().click());
	assert.equal(text.textContent, "Hide the textEl gato duerme."); assert.equal(trigger().getAttribute("aria-expanded"), "true");
	await act(async () => { trigger().dispatchEvent(Object.assign(new window.Event("click", { bubbles: true, cancelable: true }), { detail: 1 })); });
	assert.equal(text.textContent, "The text");
	assert.equal(document.activeElement, trigger(), "a pointer click keeps the focus, as on the small button");
	assert.throws(() => handle.update({ appearance: "link" as "text" }), TypeError);
	await act(async () => { applyExpandByDefault("why", false); });
}));

for (const strict of [false, true]) test(`rich option/disclosure mounts abort and clean every generation on removal/collapse/dispose (${strict ? "StrictMode replay" : "stable production identity"})`, () => fixture(async ({ ui, target, options }) => {
	const optionSlot = slot(target), disclosureSlot = slot(target), records: { signal: AbortSignal; cleanups: number; resolve: (cleanup: () => void) => void; node: Element }[] = [];
	const rich: PluginUiContent = (container, signal) => {
		const node = document.createElement("em"); node.textContent = "rich"; container.append(node);
		let resolve!: (cleanup: () => void) => void;
		const promise = new Promise<() => void>(yes => { resolve = yes; });
		records.push({ signal, cleanups: 0, resolve, node }); return promise;
	};
	const row: PluginChoiceOption = { key: "rich", label: "Rich", content: rich }, other = { key: "other", label: "Other" };
	let list!: ReturnType<PluginUi["mountOptionList"]>, disclosure!: ReturnType<PluginUi["mountDisclosure"]>;
	await act(async () => {
		list = ui.mountOptionList(optionSlot, { label: "Options", mode: "single", options: [row, other], selected: [], onChange() {} }, options);
		disclosure = ui.mountDisclosure(disclosureSlot, { label: "Detail", expanded: true, content: rich, onChange(value) { disclosure.update({ expanded: value }); } }, options);
	});
	const live = () => records.filter(record => !record.signal.aborted);
	assert.equal(live().length, 2); const old = live().find(record => optionSlot.contains(record.node))!;
	assert.ok(old); assert.ok(live().some(record => disclosureSlot.contains(record.node)));
	await act(async () => list.update({ options: [other, row], selected: ["rich"] })); assert.equal(live().length, 2);
	const optionContent = live().find(record => optionSlot.contains(record.node))!, disclosureContent = live().find(record => disclosureSlot.contains(record.node))!;
	assert.ok(optionContent && disclosureContent);
	// React dev effect replay may retire a reordered portal's content mount.
	// Production retains identity; in either mode every retired mount is aborted.
	if (!strict) assert.ok(optionContent.node === old.node, "stable production content identity");
	else if (optionContent !== old) assert.equal(old.signal.aborted, true);
	const trigger = disclosureSlot.querySelector<HTMLButtonElement>("button")!;
	disclosure.focus(); assert.ok(document.activeElement === trigger, `focus should target disclosure trigger: ${trigger?.outerHTML}`);
	await act(async () => trigger.click()); assert.equal(disclosureContent!.signal.aborted, true); assert.ok(!disclosureSlot.querySelector("em"), "collapsed content removed");
	await act(async () => list.update({ options: [other], selected: [] })); assert.equal(optionContent!.signal.aborted, true); assert.ok(!optionSlot.querySelector("em"), "removed option content removed");
	assert.ok(records.every(record => record.signal.aborted));
	await act(async () => { for (const record of records) record.resolve(() => { record.cleanups++; }); }); assert.ok(records.every(record => record.cleanups === 1));
	await act(async () => { list.dispose(); disclosure.dispose(); }); assert.ok(records.every(record => record.cleanups === 1));
}, strict));

test("all new validators reject bad mounts and updates atomically; aborted mounts/focus are inert", () => fixture(async ({ ui, target, options, store }) => {
	const callback = () => {}, optionsList = [{ label: "One", value: "one" }], choiceList = [{ key: "one", label: "One" }];
	const valid = await mounted(() => [
		ui.mountToggle(target, { label: "Switch", checked: false, onChange: callback }, options),
		ui.mountSelect(target, { label: "Select", options: optionsList, value: "one", onChange: callback }, options),
		ui.mountSlider(target, { label: "Slider", value: 0, min: 0, max: 2, onChange: callback }, options),
		ui.mountSegmentedControl(target, { label: "Segment", options: optionsList, value: "one", onChange: callback }, options),
		ui.mountCheckbox(target, { label: "Check", checked: false, onChange: callback }, options),
		ui.mountInput(target, { label: "Number", type: "number", value: "0", onChange: callback }, options),
		ui.mountTextarea(target, { label: "Text", value: "", onChange: callback }, options),
		ui.mountDisclosure(target, { label: "Detail", content: () => {}, expanded: false, onChange: callback }, options),
		ui.mountOptionList(target, { label: "Choices", mode: "single", options: choiceList, selected: [], onChange: callback }, options),
		ui.mountAnsweredOptions(target, { label: "Result", options: [{ key: "one", label: "One", selected: false }] }, options),
		ui.mountConfidencePicker(target, { label: "Confidence", value: 50, onChange: callback }, options),
		ui.mountConfidenceReadout(target, { label: "Record", value: 65 }, options),
	]);
	const snapshot = store.getSnapshot(); const count = target.children.length;
	for (const handle of valid) {
		assert.throws(() => handle.update({ label: " " }), TypeError); assert.equal(store.getSnapshot(), snapshot); assert.equal(target.children.length, count);
	}
	assert.throws(() => ui.mountOptionList(target, { label: "Choices", mode: "single", options: choiceList, selected: ["missing"], onChange: callback }, options), TypeError);
	assert.throws(() => ui.mountOptionList(target, { label: "Choices", mode: "single", options: [{ ...choiceList[0]!, markdown: "x", content: () => {} }], selected: [], onChange: callback }, options), TypeError);
	assert.throws(() => ui.mountSelect(target, { label: "Select", value: "one", options: [...optionsList, ...optionsList], onChange: callback }, options), TypeError);
	assert.throws(() => ui.mountSlider(target, { label: "Slider", value: 0, min: 0, max: -1, onChange: callback }, options), TypeError);
	assert.throws(() => ui.mountConfidenceReadout(target, { label: "Record", value: NaN }, options), TypeError);
	assert.throws(() => ui.mountConfidencePicker(target, { label: "Confidence", value: 51 as 50, onChange: callback }, options), TypeError);
	assert.equal(store.getSnapshot(), snapshot); assert.equal(target.children.length, count);
	await act(async () => { for (const handle of valid) { handle.dispose(); handle.update({ label: " " }); } });
	assert.equal(target.children.length, 0); assert.equal(store.getSnapshot().length, 0);
	const aborted = new AbortController(); aborted.abort(); const handle = ui.mountToggle(target, { label: "", checked: false, onChange: callback }, { signal: aborted.signal }); handle.focus(); handle.update({ label: " " });
	assert.equal(target.children.length, 0);
}));
