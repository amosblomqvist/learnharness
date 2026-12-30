"use client";

import { useId, useLayoutEffect, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";
import { CONFIDENCE_STOPS, type PluginAnswerDisclosureProps, type PluginAnsweredOptionsProps, type PluginCheckboxProps, type PluginChoiceContent,
	type PluginConfidencePickerProps, type PluginConfidenceReadoutProps, type PluginConfidenceValue, type PluginDisclosureProps,
	type PluginInputProps, type PluginLearnerAnswerProps, type PluginOptionListProps, type PluginSelectProps, type PluginSliderProps, type PluginTextareaProps,
	type PluginToggleProps, type PluginUiCallback, type PluginUiContent } from "@/src/core";
import { Toggle, ThinSelect, SettingsSlider, SettingsSegmentedControl } from "./settings/controls";
import { TreeCheckbox } from "./tree-presentation";
import { ConfidenceControl, ConfidenceReadout } from "./confidence-rail";
import { AnsweredOptionRow, DontKnowOptionRow, QuestionOptionRow, ANSWERED_OPTION_LIST, QC_OPTION_LIST } from "./question-option-presentation";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { Button } from "./ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible";
import { HostMarkdown } from "./host-markdown";
import { DisclosureLabel, DISCLOSURE_TEXT, QuestionDisclosureFrame } from "./question-transcript-presentation";
import { LearnerAnswer } from "./thinking-block";
import { blurAfterPointerClick } from "./focus-hygiene";
import { TranscriptChevron, transcriptDisclosureTriggerClass } from "./transcript-entry";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible, claimPluginWidgetKeys } from "./plugin-input-focus";
import { composingQuestionKey } from "./plugin-question-keys";
import { cn } from "@/lib/utils";

type Report = (error: unknown) => void;
type RenderContent = (content: PluginUiContent) => ReactNode;
function request<T>(callback: PluginUiCallback<T>, value: T, report: Report) {
	try { void Promise.resolve(callback(value)).catch(report); } catch (error) { report(error); }
}

// Validate before portal creation and before accepting a shallow update. Do not
// normalize plugin values, silently select defaults, or persist anything.
function requireValue(valid: unknown, message: string): asserts valid { if (!valid) throw new TypeError(message); }
function text(value: unknown, label: string) { requireValue(typeof value === "string", `${label} must be a string.`); }
function optionalText(value: unknown, label: string) { if (value !== undefined) text(value, label); }
function bool(value: unknown, label: string) { requireValue(typeof value === "boolean", `${label} must be a boolean.`); }
function optionalBool(value: unknown, label: string) { if (value !== undefined) bool(value, label); }
function name(value: unknown) { requireValue(typeof value === "string" && value.trim(), "Widget labels must be nonblank strings."); }
function control(props: { label: string; onChange: unknown; disabled?: boolean }) {
	name(props.label); optionalBool(props.disabled, "disabled"); requireValue(typeof props.onChange === "function", "onChange must be a function.");
}
function content(value: unknown) {
	requireValue(typeof value === "function" || (typeof HTMLElement !== "undefined" && value instanceof HTMLElement), "Content must be an HTMLElement or a mount function.");
}
function bounds(min?: number, max?: number, step?: number) {
	for (const bound of [min, max]) requireValue(bound === undefined || Number.isFinite(bound), "Range bounds must be finite.");
	requireValue(min === undefined || max === undefined || min <= max, "min must not exceed max.");
	requireValue(step === undefined || (Number.isFinite(step) && step > 0), "step must be positive and finite.");
}
export function validateToggle(props: PluginToggleProps) { control(props); bool(props.checked, "checked"); optionalText(props.title, "title"); }
export function validateCheckbox(props: PluginCheckboxProps) { control(props); bool(props.checked, "checked"); optionalBool(props.indeterminate, "indeterminate"); }
export function validateSelect(props: PluginSelectProps) {
	control(props); text(props.value, "value"); requireValue(Array.isArray(props.options), "options must be an array.");
	const seen = new Set<string>();
	for (const option of props.options) {
		text(option.value, "Option value"); name(option.label); optionalBool(option.disabled, "Option disabled");
		requireValue(!seen.has(option.value), "Option values must be unique."); seen.add(option.value);
	}
	requireValue(seen.has(props.value), "value must identify an option.");
}
export function validateSlider(props: PluginSliderProps) {
	control(props); bounds(props.min, props.max, props.step);
	requireValue(Number.isFinite(props.min) && Number.isFinite(props.max) && Number.isFinite(props.value) && props.value >= props.min && props.value <= props.max, "Slider value must be within finite min/max bounds.");
	const steps = (props.value - props.min) / (props.step ?? 1);
	requireValue(Math.abs(steps - Math.round(steps)) <= 1e-7, "Slider value must align with step.");
	optionalText(props.display, "display"); optionalBool(props.showLabel, "showLabel");
}
function textField(props: PluginInputProps | PluginTextareaProps) {
	control(props); text(props.value, "value"); optionalText(props.placeholder, "placeholder"); optionalBool(props.readOnly, "readOnly");
}
export function validateInput(props: PluginInputProps) {
	textField(props); requireValue(props.type === undefined || props.type === "text" || props.type === "number", "Input type must be text or number.");
	bounds(props.min, props.max, props.step);
	// The input's browser value is a string even for numbers; invalid in-progress
	// numeric tokens may report an empty string. The host never coerces it.
	if (props.type === "number" && props.value !== "") requireValue(/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(props.value) && Number.isFinite(Number(props.value)), "Number input value must be a browser number string or empty.");
}
export function validateTextarea(props: PluginTextareaProps) {
	textField(props); requireValue(props.rows === undefined || (Number.isSafeInteger(props.rows) && props.rows > 0), "rows must be a positive integer.");
}
export function validateDisclosure(props: PluginDisclosureProps) {
	control(props); bool(props.expanded, "expanded"); content(props.content);
	requireValue(props.appearance === undefined || props.appearance === "button" || props.appearance === "text", "appearance must be button or text.");
}
function choices(options: readonly PluginChoiceContent[]) {
	requireValue(Array.isArray(options), "options must be an array."); const seen = new Set<string>();
	for (const option of options) {
		text(option.key, "Option key"); requireValue(!seen.has(option.key), "Option keys must be unique."); seen.add(option.key);
		name(option.label); optionalText(option.letter, "letter"); optionalText(option.description, "description"); optionalText(option.markdown, "markdown");
		if (option.content !== undefined) { content(option.content); requireValue(option.markdown === undefined, "Choose either markdown or content, not both."); }
	}
	return seen;
}
export function validateOptionList(props: PluginOptionListProps) {
	control(props); requireValue(props.mode === "single" || props.mode === "multiple", "Option mode must be single or multiple.");
	const keys = choices(props.options);
	for (const [index, option] of props.options.entries()) {
		optionalBool(option.disabled, "Option disabled");
		if (option.dontKnow === undefined) continue;
		requireValue(option.dontKnow === true, "Option dontKnow must be true or absent.");
		requireValue(index === props.options.length - 1, "Only the last option can be dontKnow.");
		requireValue([option.letter, option.description, option.markdown, option.content].every(value => value === undefined), "A dontKnow option has only a key and a label.");
	}
	requireValue(Array.isArray(props.selected) && new Set(props.selected).size === props.selected.length && props.selected.every(key => keys.has(key)), "selected must contain unique option keys.");
	requireValue(props.mode !== "single" || props.selected.length <= 1, "Single mode allows at most one selected key.");
	requireValue(props.selected.length <= 1 || !props.options.some(option => option.dontKnow && props.selected.includes(option.key)), "A selected dontKnow option must be the only one.");
}
export function validateAnsweredOptions(props: PluginAnsweredOptionsProps) {
	name(props.label); choices(props.options);
	for (const option of props.options) { bool(option.selected, "selected"); optionalBool(option.correct, "correct"); }
}
function language(value: { lang?: unknown; dir?: unknown }) {
	optionalText(value.lang, "lang"); requireValue(value.dir === undefined || value.dir === "ltr" || value.dir === "rtl" || value.dir === "auto", "dir must be ltr, rtl or auto.");
}
export function validateAnswerDisclosure(props: PluginAnswerDisclosureProps) {
	requireValue(props.label === "Why" || props.label === "Answer", 'An answer disclosure\'s label must be "Why" or "Answer".');
	requireValue(Array.isArray(props.parts) && props.parts.length > 0, "parts must be a nonempty array.");
	for (const [index, part] of props.parts.entries()) {
		text(part.markdown, "Part markdown"); language(part);
		requireValue(index > 0 || part.label === undefined, "The first part uses the section's own label.");
		if (part.label !== undefined) name(part.label);
	}
}
export function validateLearnerAnswer(props: PluginLearnerAnswerProps) { text(props.text, "text"); language(props); }
export function validateConfidencePicker(props: PluginConfidencePickerProps) {
	control(props); requireValue(CONFIDENCE_STOPS.includes(props.value), "Confidence must be one of 0, 30, 50, 70, 90, 100.");
}
export function validateConfidenceReadout(props: PluginConfidenceReadoutProps) {
	name(props.label); requireValue(Number.isFinite(props.value) && props.value >= 0 && props.value <= 100, "Confidence must be a finite percentage from 0 to 100.");
}

/** Each new focus handle locates only its own actual native control, including
 * the selected or first enabled choice in a group. Use host interaction
 * eligibility to avoid stealing focus from covered surfaces. */
export function PluginWidgetFocus({ target, selector, orderedCandidates, localKeys, disabled, action, children }: {
	target: HTMLElement; selector: string; orderedCandidates?: (elements: HTMLElement[]) => HTMLElement[]; localKeys: readonly string[]; disabled(): boolean;
	action: { current: (() => void) | null }; children: ReactNode;
}) {
	const controller = useOptionalInteractionLayers();
	useLayoutEffect(() => {
		const release = claimPluginWidgetKeys(target, selector, localKeys);
		const focus = () => {
			if (disabled()) return;
			const elements = [...target.querySelectorAll<HTMLElement>(selector)];
			const candidates = orderedCandidates ? orderedCandidates(elements) : elements;
			candidates.find(element => isInteractionScopeEligible(element, controller))?.focus();
		};
		action.current = focus;
		return () => { release(); if (action.current === focus) action.current = null; };
	}, [target, selector, orderedCandidates, localKeys, disabled, action, controller]);
	return children;
}

export function PluginToggle(props: PluginToggleProps & { report: Report }) {
	return <Toggle {...props} onChange={value => request(props.onChange, value, props.report)} />;
}
export function PluginSelect({ label, value, options, disabled, onChange, report }: PluginSelectProps & { report: Report }) {
	return <ThinSelect ariaLabel={label} value={value} options={options} disabled={disabled} onChange={next => request(onChange, next, report)} />;
}
export function PluginSlider(props: PluginSliderProps & { report: Report }) {
	return <SettingsSlider {...props} onChange={value => request(props.onChange, value, props.report)} />;
}
export function PluginCheckbox({ label, checked, indeterminate, disabled, onChange, report }: PluginCheckboxProps & { report: Report }) {
	return <TreeCheckbox aria-label={label} checked={checked} indeterminate={indeterminate} disabled={disabled}
		onChange={event => {
			// Native clicks clear indeterminate even if the caller rejects the
			// proposal. React restores checked; explicitly restore this DOM-only bit.
			const element = event.currentTarget;
			request(onChange, element.checked, report); element.indeterminate = !!indeterminate;
		}} />;
}
export function PluginInput({ label, value, type = "text", onChange, report, disabled, readOnly, min, max, step, placeholder }: PluginInputProps & { report: Report }) {
	return <Input type={type} aria-label={label} value={value} disabled={disabled} readOnly={readOnly} min={min} max={max} step={step}
		placeholder={placeholder} onChange={event => request(onChange, event.currentTarget.value, report)} />;
}
export function PluginTextarea({ label, value, onChange, report, disabled, readOnly, rows, placeholder }: PluginTextareaProps & { report: Report }) {
	return <Textarea aria-label={label} value={value} disabled={disabled} readOnly={readOnly} rows={rows} placeholder={placeholder}
		onChange={event => request(onChange, event.currentTarget.value, report)} />;
}
export function PluginDisclosure({ label, expanded, disabled, onChange, content, appearance, report, renderContent }: PluginDisclosureProps & { report: Report; renderContent: RenderContent }) {
	return <Collapsible open={expanded} onOpenChange={next => request(onChange, next, report)} disabled={disabled}>
		<CollapsibleTrigger asChild>{appearance === "text"
			? <button data-plugin-disclosure-trigger="" type="button" disabled={disabled} onClick={blurAfterPointerClick} className={cn(transcriptDisclosureTriggerClass, "w-fit font-medium disabled:cursor-default disabled:opacity-50")}>
				{label}<TranscriptChevron />
			</button>
			: <Button data-plugin-disclosure-trigger="" type="button" variant="ghost" size="sm" disabled={disabled}>
				<ChevronRightIcon aria-hidden className={cn("transition-transform", expanded && "rotate-90")} />{label}
			</Button>}</CollapsibleTrigger>
		{expanded && <CollapsibleContent className={appearance === "text" ? "mt-1.5" : undefined}>{renderContent(content)}</CollapsibleContent>}
	</Collapsible>;
}

/** Root-local walk only. Native dock/Tab/submit owners are unchanged. Arrow
 * walking itself does not publish a new selection for question-option rows. */
function useChoiceWalk(selector: string, onMove?: (button: HTMLButtonElement) => void) {
	const controller = useOptionalInteractionLayers();
	return (event: KeyboardEvent<HTMLElement>) => {
		if (event.defaultPrevented || composingQuestionKey(event) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
		if (!(onMove ? ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"] : ["ArrowUp", "ArrowDown"]).includes(event.key)) return;
		const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(selector)].filter(button => isInteractionScopeEligible(button, controller));
		const index = buttons.indexOf(event.target as HTMLButtonElement);
		if (index < 0) return;
		const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 :
			Math.max(0, Math.min(buttons.length - 1, index + (event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1)));
		event.preventDefault(); event.stopPropagation(); buttons[next]!.focus();
		if (next !== index) onMove?.(buttons[next]!);
	};
}
export function PluginSegmentedControl(props: PluginSelectProps & { report: Report }) {
	const walk = useChoiceWalk('button[role="radio"]', button => button.click());
	return <div onKeyDown={walk}><SettingsSegmentedControl {...props} onChange={value => request(props.onChange, value, props.report)} /></div>;
}
function ChoiceLabel({ option, renderContent, descriptionId }: { option: PluginChoiceContent; renderContent: RenderContent; descriptionId: string }) {
	return <>{option.content !== undefined ? <span inert>{renderContent(option.content)}</span> : option.markdown !== undefined ? <HostMarkdown text={option.markdown} passiveLinks /> : option.label}
		{option.description !== undefined && <span id={descriptionId} className="lh-prose block text-xs text-muted-foreground"><HostMarkdown text={option.description} passiveLinks /></span>}
	</>;
}
/** An aria-label replaces the row's visible text, so it has to carry the letter too. */
const optionName = ({ letter, label }: PluginChoiceContent) => letter ? `${letter} ${label}` : label;
export function PluginOptionList({ props, current, report, renderContent }: { props: PluginOptionListProps; current(): PluginOptionListProps; report: Report; renderContent: RenderContent }) {
	const controller = useOptionalInteractionLayers();
	const walk = useChoiceWalk('button[data-plugin-choice]');
	const descriptionPrefix = useId();
	return <div role={props.mode === "single" ? "radiogroup" : "group"} aria-label={props.label} className={QC_OPTION_LIST} onKeyDown={walk}>
		{props.options.map((option, index) => {
			const selected = props.selected.includes(option.key), descriptionId = `${descriptionPrefix}-${index}`;
			const row = {
				selected, "data-plugin-choice": option.key, disabled: props.disabled || option.disabled,
				className: cn(!selected && "focus-visible:ring-1 focus-visible:ring-border focus-visible:bg-accent/40", "disabled:opacity-40 disabled:cursor-not-allowed"),
				onClick: (event: MouseEvent<HTMLButtonElement>) => {
					const latest = current();
					const pressed = latest.options.find(item => item.key === option.key);
					if (latest.disabled || !pressed || pressed.disabled || !isInteractionScopeEligible(event.currentTarget, controller)) return;
					const others = latest.selected.filter(key => key !== option.key && !latest.options.some(item => item.key === key && item.dontKnow));
					const wasSelected = latest.selected.includes(option.key);
					const next = pressed.dontKnow ? (wasSelected ? [] : [option.key])
						: latest.mode === "single" ? [option.key] : wasSelected ? others : [...others, option.key];
					request(props.onChange, next, report);
				},
			};
			if (option.dontKnow) return <DontKnowOptionRow key={option.key} {...row}>{option.label}</DontKnowOptionRow>;
			return <QuestionOptionRow key={option.key} {...row} multiple={props.mode === "multiple"} letter={option.letter}
				aria-label={optionName(option)} aria-describedby={option.description !== undefined ? descriptionId : undefined}><ChoiceLabel option={option} renderContent={renderContent} descriptionId={descriptionId} /></QuestionOptionRow>;
		})}
	</div>;
}
export function PluginAnsweredOptions({ label, options, renderContent }: PluginAnsweredOptionsProps & { renderContent: RenderContent }) {
	const descriptionPrefix = useId();
	return <div role="list" aria-label={label} className={ANSWERED_OPTION_LIST}>{options.map((option, index) => {
		const descriptionId = `${descriptionPrefix}-${index}`;
		return <AnsweredOptionRow key={option.key} role="listitem" aria-label={`${optionName(option)}, ${option.selected ? "selected" : "not selected"}${option.correct === undefined ? "" : option.correct ? ", correct option" : ", incorrect option"}`}
			aria-describedby={option.description !== undefined ? descriptionId : undefined} selected={option.selected} correct={option.correct} letter={option.letter}>
			<ChoiceLabel option={option} renderContent={renderContent} descriptionId={descriptionId} />
		</AnsweredOptionRow>;
	})}</div>;
}
export function PluginAnswerDisclosure({ label, parts }: PluginAnswerDisclosureProps) {
	return <QuestionDisclosureFrame label={label}>{parts.map((part, index) => {
		const heading = index === 0 ? label : part.label;
		return <div key={index} className={index > 0 ? "mt-1.5" : undefined}>
			{heading && <DisclosureLabel>{heading}</DisclosureLabel>}
			<div lang={part.lang} dir={part.dir} className="inline"><HostMarkdown className={DISCLOSURE_TEXT} text={part.markdown} /></div>
		</div>;
	})}</QuestionDisclosureFrame>;
}
export function PluginLearnerAnswer({ text, lang, dir }: PluginLearnerAnswerProps) {
	return text.trim() ? <LearnerAnswer plain text={text} lang={lang} dir={dir} /> : null;
}
export function PluginConfidencePicker(props: PluginConfidencePickerProps & { report: Report }) {
	const controller = useOptionalInteractionLayers();
	const change = (value: number) => request(props.onChange, value as PluginConfidenceValue, props.report);
	return <ConfidenceControl {...props} onChange={change} onKeyDown={event => {
		if (event.defaultPrevented || composingQuestionKey(event) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !isInteractionScopeEligible(event.currentTarget, controller)) return;
		const index = CONFIDENCE_STOPS.indexOf(props.value);
		let next: number;
		switch (event.key) {
			case "ArrowRight": case "ArrowUp": next = Math.min(index + 1, CONFIDENCE_STOPS.length - 1); break;
			case "ArrowLeft": case "ArrowDown": next = Math.max(index - 1, 0); break;
			case "Home": next = 0; break;
			case "End": next = CONFIDENCE_STOPS.length - 1; break;
			default: return;
		}
		event.preventDefault(); event.stopPropagation(); if (next !== index) change(CONFIDENCE_STOPS[next]!);
	}} />;
}
export function PluginConfidenceReadout({ label, value }: PluginConfidenceReadoutProps) {
	return <ConfidenceReadout role="img" aria-label={`${label}: ${value} percent`} value={value} />;
}
