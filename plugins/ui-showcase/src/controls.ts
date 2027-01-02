import type { PluginUi, PluginConfidenceValue, PluginChoiceOption, PluginUiContent } from "learnharness-plugin-api";
import { Scope, button, element, example, note, readout } from "./dom.ts";

export function mountControls(ui: PluginUi, body: HTMLElement, life: Scope) {
  note(body, "Standalone native controls outside settings. Values are local, updated explicitly on each callback; the rejected switch demonstrates that a callback alone changes nothing. Number input publishes a string, not a converted number.");
  const options = { signal: life.signal };
  const show = readout(body, "controls");
  const state = { enabled: true, rejectedRequests: 0, select: "a", segment: "b", slider: 50, checked: false, mixed: true, text: "Local draft", number: "3", multiline: "A local note", markdown: "## Live Markdown\n\nEdit **this** text, or $x^2$.", expanded: false };
  const toggle = life.widget(ui.mountToggle(example(body, "toggle", "Enable controls"), { label: "Enable controls", checked: state.enabled, onChange(checked) { state.enabled = checked; render(); } }, options));
  life.widget(ui.mountToggle(example(body, "rejected-toggle", "Reject the proposed change"), { label: "Rejected switch", checked: false, onChange() { state.rejectedRequests++; render(); } }, options));
  const choices = [{ value: "a", label: "First" }, { value: "b", label: "Second" }, { value: "c", label: "Unavailable", disabled: true }];
  const select = life.widget(ui.mountSelect(example(body, "select", "Dropdown"), { label: "Dropdown", options: choices, value: state.select, onChange(value) { state.select = value; render(); } }, options));
  const segment = life.widget(ui.mountSegmentedControl(example(body, "segmented", "Segmented control"), { label: "Segmented control", options: choices, value: state.segment, onChange(value) { state.segment = value; render(); } }, options));
  const slider = life.widget(ui.mountSlider(example(body, "slider"), { label: "Amount", min: 0, max: 100, step: 5, value: state.slider, onChange(value) { state.slider = value; render(); } }, options));
  const checkbox = life.widget(ui.mountCheckbox(example(body, "checkbox", "Indeterminate checkbox"), { label: "Checkbox", checked: state.checked, indeterminate: state.mixed, onChange(checked) { state.checked = checked; state.mixed = false; render(); } }, options));
  const input = life.widget(ui.mountInput(example(body, "text-input", "Text input"), { label: "Text input", value: state.text, onChange(value) { state.text = value; render(); } }, options));
  const number = life.widget(ui.mountInput(example(body, "number-input", "Number input"), { label: "Number input", type: "number", min: 0, max: 10, step: 1, value: state.number, onChange(value) { state.number = value; render(); } }, options));
  const textarea = life.widget(ui.mountTextarea(example(body, "textarea", "Textarea"), { label: "Textarea", rows: 3, value: state.multiline, onChange(value) { state.multiline = value; render(); } }, options));
  // Newer than the app version this gallery requires.
  const markdown = typeof ui.mountMarkdownEditor === "function" ? life.widget(ui.mountMarkdownEditor(example(body, "markdown-editor", "Markdown editor"), { label: "Markdown editor", find: "Find in text", value: state.markdown, onChange(value) { state.markdown = value; render(); } }, options)) : undefined;
  const disclosureContent: PluginUiContent = (container, signal) => {
    const message = element("p", "Plugin-owned content mounts only while expanded."); container.append(message);
    if (signal.aborted) message.remove();
    return () => message.remove();
  };
  const disclosure = life.widget(ui.mountDisclosure(example(body, "disclosure"), { label: "Show detail", expanded: state.expanded, content: disclosureContent, onChange(expanded) { state.expanded = expanded; render(); } }, options));
  button(ui, body, life, "focus-text-input", { label: "Focus text input", variant: "outline", onClick() { input.focus(); } });
  function render() {
    const disabled = !state.enabled;
    toggle.update({ checked: state.enabled }); select.update({ value: state.select, disabled }); segment.update({ value: state.segment, disabled });
    slider.update({ value: state.slider, disabled, display: `${state.slider}%` }); checkbox.update({ checked: state.checked, indeterminate: state.mixed, disabled });
    input.update({ value: state.text, disabled }); number.update({ value: state.number, disabled }); textarea.update({ value: state.multiline, disabled }); markdown?.update({ value: state.markdown, disabled });
    disclosure.update({ expanded: state.expanded, disabled }); show(state);
  }
  render();
}

export function mountChoices(ui: PluginUi, body: HTMLElement, life: Scope) {
  note(body, "Native question option and answered-option paint, not a native question. The plugin owns all selection, correctness flags and confidence values; this demonstration does not grade, submit or store anything.");
  const options = { signal: life.signal };
  const show = readout(body, "choices");
  let single: readonly string[] = ["a"], multiple: readonly string[] = [], confidence: PluginConfidenceValue = 50;
  const rich: PluginUiContent = (container) => { const content = element("em", "Plugin-owned visual content"); container.append(content); return () => content.remove(); };
  const rows: readonly PluginChoiceOption[] = [
    { key: "a", letter: "A", label: "Plain option" },
    { key: "b", letter: "B", label: "Math option", markdown: "$a^2+b^2=c^2$", description: "Optional **Markdown** subtext." },
    { key: "c", letter: "C", label: "Rich option", content: rich },
    { key: "d", letter: "D", label: "Unavailable option", disabled: true },
  ];
  const one = life.widget(ui.mountOptionList(example(body, "single-options", "Single choice"), { label: "Single choice", mode: "single", options: rows, selected: single, onChange(next) { single = next; render(); } }, options));
  const many = life.widget(ui.mountOptionList(example(body, "multi-options", "Multiple choices"), { label: "Multiple choices", mode: "multiple", options: rows.map(({ letter: _letter, ...row }) => row), selected: multiple, onChange(next) { multiple = next; render(); } }, options));
  life.widget(ui.mountAnsweredOptions(example(body, "answered-options", "Caller-supplied feedback examples"), { label: "Feedback examples", options: [
    { key: "a", letter: "A", label: "Selected correct", selected: true, correct: true },
    { key: "b", letter: "B", label: "Selected incorrect", selected: true, correct: false },
    { key: "c", letter: "C", label: "Unselected correct", selected: false, correct: true },
    { key: "d", letter: "D", label: "Unselected incorrect", selected: false, correct: false },
    { key: "e", label: "Selected without grading", selected: true },
    { key: "f", label: "Unselected without grading", selected: false },
  ] }, options));
  const picker = life.widget(ui.mountConfidencePicker(example(body, "confidence-picker"), { label: "Confidence", value: confidence, onChange(value) { confidence = value; render(); } }, options));
  const record = life.widget(ui.mountConfidenceReadout(example(body, "confidence-readout", "Static confidence record"), { label: "Confidence record", value: confidence }, options));
  life.widget(ui.mountConfidenceReadout(example(body, "confidence-arbitrary", "Non-stop recorded percentage"), { label: "Recorded percentage", value: 65 }, options));
  function render() { one.update({ selected: single }); many.update({ selected: multiple }); picker.update({ value: confidence }); record.update({ value: confidence }); show({ single, multiple, confidence }); }
  render();
}
