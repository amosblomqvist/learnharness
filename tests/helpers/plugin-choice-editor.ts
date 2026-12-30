import type { PluginUi, PluginQuestionAnswerState, PluginQuestionEditorKey } from "../../src/core";

// Example author adapter used by both real host dock fixtures. All widget
// selection belongs to the editor draft, not to native question state.
export function mountChoiceEditor(ui: PluginUi, container: HTMLElement, signal: AbortSignal, initial: PluginQuestionAnswerState, active: boolean,
	publish: (value: PluginQuestionAnswerState) => void, handleKeyDown?: (key: PluginQuestionEditorKey) => "handled" | "pass") {
	const selected = (value: PluginQuestionAnswerState): readonly string[] => value.status !== "empty" && (value.value === "a" || value.value === "b") ? [value.value] : [];
	const widget = ui.mountOptionList(container, {
		label: "Choose a value", mode: "single", selected: selected(initial), disabled: !active,
		options: [{ key: "a", label: "Choice A" }, { key: "b", label: "Choice B" }],
		onChange(keys) {
			if (!active || signal.aborted) return;
			widget.update({ selected: keys });
			publish(keys.length ? { status: "ready", value: keys[0]! } : { status: "empty" });
		},
	}, { signal });
	return {
		update(value: PluginQuestionAnswerState, nextActive: boolean) { active = nextActive; widget.update({ selected: selected(value), disabled: !active }); },
		focus() { widget.focus(); },
		dispose() { widget.dispose(); },
		handleKeyDown,
	};
}
