import type { PluginChoiceContent, PluginUi } from "learnharness-plugin-api";

function renderLabel(row: HTMLElement, option: PluginChoiceContent) {
  row.setAttribute("data-label", option.label);
  if (option.letter) row.setAttribute("data-letter", option.letter);
  const content = option.content;
  if (content && typeof content !== "function") row.append(content);
  else row.textContent = option.markdown ?? option.label;
}

/** A test double for the controlled option widgets. Keeps each row so updates do not erase focus. */
export const optionWidgets: Pick<PluginUi, "mountOptionList" | "mountAnsweredOptions"> = {
  mountOptionList(slot, initial) {
    let props = initial;
    const group = slot.ownerDocument.createElement("div");
    const rows = props.options.map(option => {
      const button = slot.ownerDocument.createElement("button");
      button.setAttribute("data-test-option", option.key);
      button.addEventListener("click", () => {
        if (button.disabled) return;
        const selected = props.selected;
        void props.onChange(props.mode === "single" ? [option.key] : selected.includes(option.key) ? selected.filter(key => key !== option.key) : [...selected, option.key]);
      });
      group.append(button);
      renderLabel(button, option);
      return button;
    });
    slot.append(group);
    function apply() {
      group.setAttribute("role", props.mode === "single" ? "radiogroup" : "group");
      group.setAttribute("aria-label", props.label);
      rows.forEach((button, index) => {
        const option = props.options[index]!;
        button.disabled = !!props.disabled || !!option.disabled;
        button.setAttribute("role", props.mode === "single" ? "radio" : "checkbox");
        button.setAttribute("aria-checked", String(props.selected.includes(option.key)));
        button.setAttribute("aria-label", option.label);
      });
    }
    apply();
    return {
      update(next) { props = { ...props, ...next }; apply(); },
      focus() { (rows.find(row => !row.disabled && row.getAttribute("aria-checked") === "true") ?? rows.find(row => !row.disabled))?.focus(); },
      dispose() { group.remove(); },
    };
  },
  mountAnsweredOptions(slot, props) {
    const list = slot.ownerDocument.createElement("div");
    list.setAttribute("aria-label", props.label);
    list.setAttribute("role", "list");
    for (const option of props.options) {
      const row = slot.ownerDocument.createElement("div");
      row.setAttribute("data-test-answered", option.key);
      row.setAttribute("aria-label", `${option.label}, ${option.selected ? "selected" : "not selected"}${option.correct === undefined ? "" : option.correct ? ", correct option" : ", incorrect option"}`);
      row.setAttribute("data-selected", String(option.selected));
      if (option.correct !== undefined) row.setAttribute("data-correct", String(option.correct));
      renderLabel(row, option);
      list.append(row);
    }
    slot.append(list);
    return { update() {}, dispose() { list.remove(); } };
  },
};

export const optionButtons = (root: HTMLElement) => [...root.querySelectorAll<HTMLButtonElement>("[data-test-option]")];
export const answeredRows = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>("[data-test-answered]")];
export const pickOption = (root: HTMLElement, label: string) => optionButtons(root).find(row => row.getAttribute("data-label") === label)!.click();