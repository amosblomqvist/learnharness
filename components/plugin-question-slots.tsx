"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ConfidenceRecord } from "./confidence-rail";
import { freezePluginQuestionValue, clonePluginQuestionJson, type PluginQuestionMountContext, type PluginQuestionAnswer, type PluginQuestionSnapshot, type PluginQuestionGradingOutcome } from "@/src/core";
import type { PluginCleanup } from "@/src/core";
import type { QuestionRendererRegistration } from "./plugin-manager";
import { ToolContentResponse } from "./ai-elements/message";
import { ThinkingBlock } from "./thinking-block";

export function questionMountContext(snapshot: PluginQuestionSnapshot, chatId: string, signal: AbortSignal): PluginQuestionMountContext {
	return Object.freeze({ input: freezePluginQuestionValue(clonePluginQuestionJson(snapshot.input)) as unknown as PluginQuestionSnapshot["input"], chatId, questionId: snapshot.questionId, contractVersion: snapshot.contractVersion, variant: snapshot.variant, signal });
}

export function PluginQuestionPresentation({ snapshot, chatId, registration, answer, failed, headerRoot, footerRoot }: {
	snapshot: PluginQuestionSnapshot; chatId: string; registration?: QuestionRendererRegistration; answer?: PluginQuestionAnswer; failed?: () => void; headerRoot?: RefObject<HTMLElement | null>; footerRoot?: RefObject<HTMLElement | null>;
}) {
	const root = useRef<HTMLDivElement>(null);
	const [unavailable, setUnavailable] = useState(false);
	// Confidence records the answered view placed, drawn by the app.
	const [records, setRecords] = useState<readonly { container: HTMLElement; value: number; token: object; key: string }[]>([]);
	const recordKeys = useRef(0);
	const mount = answer ? registration?.renderer.mountAnswered : registration?.renderer.mountQuestion;
	const failure = useRef(failed); failure.current = failed;
	useEffect(() => {
		setUnavailable(false);
		if (!mount || !root.current) return;
		const controller = new AbortController();
		const container = root.current.ownerDocument.createElement("div");
		root.current.append(container);
		// All slots belong to this mount generation. Late callbacks and async
		// cleanup can only mutate detached children, never a replacement's UI.
		const headerContainer = answer && headerRoot?.current ? container.ownerDocument.createElement("span") : undefined;
		if (headerContainer) {
			headerContainer.className = "inline-flex items-center";
			headerRoot!.current!.append(headerContainer);
		}
		const footerContainer = answer && footerRoot?.current ? container.ownerDocument.createElement("div") : undefined;
		if (footerContainer) footerRoot!.current!.append(footerContainer);
		let cleanup: void | PluginCleanup;
		const dispose = (value: void | PluginCleanup) => { try { if (value) void Promise.resolve(value()).catch(() => {}); } catch {} };
		const release = () => {
			controller.abort();
			const value = cleanup; cleanup = undefined;
			dispose(value);
			container.remove(); headerContainer?.remove(); footerContainer?.remove();
		};
		const fail = () => {
			if (controller.signal.aborted) return;
			release(); setUnavailable(true); failure.current?.();
		};
		const context = questionMountContext(snapshot, chatId, controller.signal);
		const confidence = answer?.confidence;
		const mountConfidence = (target: HTMLElement, id: string): PluginCleanup => {
			const value = typeof id === "string" && confidence && Object.hasOwn(confidence, id) ? confidence[id] : undefined;
			if (controller.signal.aborted || value === undefined || !(target instanceof HTMLElement)) return () => {};
			const token = {};
			const key = String(++recordKeys.current);
			setRecords(previous => [...previous, { container: target, value, token, key }]);
			return () => setRecords(previous => previous.filter(record => record.token !== token));
		};
		controller.signal.addEventListener("abort", () => setRecords([]), { once: true });
		try {
			Promise.resolve(mount(container, answer ? Object.freeze({ ...context, answer: freezePluginQuestionValue(clonePluginQuestionJson(answer.answer)), ...(confidence ? { confidence } : {}), mountConfidence, ...(snapshot.requiresGrading && answer.grading !== undefined ? { grading: freezePluginQuestionValue(clonePluginQuestionJson(answer.grading)) as PluginQuestionGradingOutcome } : {}), ...(headerContainer ? { headerContainer } : {}), ...(footerContainer ? { footerContainer } : {}) }) : context as never)).then(value => {
				if (controller.signal.aborted) dispose(value); else cleanup = value;
			}, fail);
		} catch { fail(); }
		return release;
		// Stable saved identity: canonical adoption does not remount slots.
	}, [mount, snapshot.questionId, chatId, headerRoot, footerRoot]);
	const fallback = !mount || unavailable;
	return <>
		{/* Keep the host root attached even during fallback so a replacement
		    generation can mount immediately; each mount still owns its child. */}
		<div ref={root} hidden={fallback} />
		{!fallback && records.map(record => createPortal(<ConfidenceRecord value={record.value} />, record.container, record.key))}
		{fallback && (answer
			? <div className="whitespace-pre-wrap text-sm">{typeof answer.answer === "string" ? answer.answer : JSON.stringify(answer.answer, null, 2)}</div>
			: <ToolContentResponse>{snapshot.input.question}</ToolContentResponse>)}
		{/* Without the plugin's view, the app still shows every saved confidence. */}
		{fallback && answer?.confidence && Object.entries(answer.confidence).map(([id, value]) => <ConfidenceRecord key={id} value={value} className="mt-2" />)}
	</>;
}

export function PluginQuestionAnswered({ snapshot, answer, chatId, registration }: { snapshot: PluginQuestionSnapshot; answer: PluginQuestionAnswer; chatId: string; registration?: QuestionRendererRegistration }) {
	const headerRoot = useRef<HTMLSpanElement>(null);
	const footerRoot = useRef<HTMLDivElement>(null);
	return <>
		{/* Reading precedes the question, exactly as in native answered cards.
		    Presence remains authoritative, including defined empty channels. */}
		{(answer.readingThinking !== undefined || !!answer.images?.readingThinking?.length) && <ThinkingBlock
			testId="reading-thinking-block" label="YOUR THINKING" text={answer.readingThinking ?? ""} images={answer.images?.readingThinking} defaultOpen
		/>}
		<div data-testid="plugin-question-answered" className="rounded-2xl border bg-card px-4 py-3">
			<div className="mb-2 flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">{snapshot.label}<span ref={headerRoot} className="inline-flex items-center" /></div>
			<PluginQuestionPresentation snapshot={snapshot} answer={answer} chatId={chatId} registration={registration} headerRoot={headerRoot} footerRoot={footerRoot} />
			{(answer.thinking !== undefined || !!answer.images?.thinking?.length) && <ThinkingBlock
				testId="your-thinking" label="YOUR THINKING" text={answer.thinking ?? ""} images={answer.images?.thinking} inCard
			/>}
			<div ref={footerRoot} />
		</div>
	</>;
}
