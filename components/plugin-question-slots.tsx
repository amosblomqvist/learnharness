"use client";

import { useEffect, useMemo, useRef, useState, type ReactPortal, type RefObject } from "react";
import { createPortal } from "react-dom";
import { freezePluginQuestionValue, clonePluginQuestionJson, pluginQuestionOccurrenceKey, matchesPluginQuestionAvailability, type PluginQuestionMountContext, type PluginQuestionAnswer, type PluginSavedQuestionSnapshot, type PluginQuestionGradingOutcome, type JsonValue } from "@/src/core";
import type { PluginCleanup } from "@/src/core";
import type { QuestionRendererRegistration } from "./plugin-manager";
import { ToolContentResponse } from "./ai-elements/message";
import { ThinkingBlock } from "./thinking-block";
import { StatusBadge } from "./ui/status-badge";
import { readOutcomeBadge } from "./plugin-badge";
import { useI18n } from "@/components/i18n-provider";

export function questionMountContext(snapshot: PluginSavedQuestionSnapshot, chatId: string, signal: AbortSignal): PluginQuestionMountContext<JsonValue, PluginSavedQuestionSnapshot["input"]> {
	return Object.freeze({ input: freezePluginQuestionValue(clonePluginQuestionJson(snapshot.input)) as unknown as PluginSavedQuestionSnapshot["input"], chatId, questionId: snapshot.questionId, contractVersion: snapshot.contractVersion, variant: snapshot.variant, signal });
}

export function questionRendererMatches(snapshot: PluginSavedQuestionSnapshot, registration?: QuestionRendererRegistration): registration is QuestionRendererRegistration {
	return registration?.pluginId === snapshot.pluginId && registration.isCurrent?.() !== false
		&& registration.renderer.id === snapshot.typeId && registration.renderer.supportedContractVersions.includes(snapshot.contractVersion)
		&& matchesPluginQuestionAvailability(snapshot, registration.renderer);
}

export function PluginQuestionPresentation({ snapshot, chatId, registration, answer, failed, headerRoot, footerRoot }: {
	snapshot: PluginSavedQuestionSnapshot; chatId: string; registration?: QuestionRendererRegistration; answer?: PluginQuestionAnswer; failed?: () => void; headerRoot?: RefObject<HTMLElement | null>; footerRoot?: RefObject<HTMLElement | null>;
}) {
	const root = useRef<HTMLDivElement>(null);
	const [unavailable, setUnavailable] = useState(false);
	const [hostBadge, setHostBadge] = useState<{ owner: object; portal: ReactPortal } | null>(null);
	const renderer = questionRendererMatches(snapshot, registration) ? registration.renderer : undefined;
	const boundAnswer = answer && answer.questionId === snapshot.questionId && answer.pluginId === snapshot.pluginId && answer.typeId === snapshot.typeId && answer.contractVersion === snapshot.contractVersion;
	const mount = answer ? (boundAnswer ? renderer?.mountAnswered : undefined) : renderer?.mountQuestion;
	const savedGrading = boundAnswer && snapshot.requiresGrading ? answer?.grading : undefined;
	const format = savedGrading !== undefined ? renderer?.formatGradingBadge : undefined;
	const occurrenceKey = pluginQuestionOccurrenceKey(snapshot.occurrence);
	// Use stable saved identity rather than a new canonical object on each GET.
	const owner = useMemo(() => ({}), [mount, format, registration, snapshot.questionId, snapshot.contractVersion, occurrenceKey, answer?.answeredAt, chatId]);
	const failure = useRef(failed); failure.current = failed;
	useEffect(() => {
		setUnavailable(false);
		setHostBadge(null);
		if ((!mount && !format) || !root.current) return;
		if (registration?.isCurrent?.() === false) { setUnavailable(true); return; }
		const { ownerDocument } = root.current;
		const header = answer ? headerRoot?.current : undefined;
		let grading: PluginQuestionGradingOutcome | undefined;
		try {
			if (savedGrading !== undefined) grading = freezePluginQuestionValue(clonePluginQuestionJson(savedGrading)) as PluginQuestionGradingOutcome;
		} catch { setUnavailable(true); failure.current?.(); return; }
		const badge = header ? readOutcomeBadge(format, grading, registration?.report) : undefined;
		// A formatter can synchronously unregister its own renderer.
		if (registration?.isCurrent?.() === false) { setUnavailable(true); return; }
		// All slots belong to this generation. Late callbacks and async cleanup
		// can only mutate detached children, never a replacement's UI.
		const suffix = header && (mount || badge) ? ownerDocument.createElement("span") : undefined;
		if (suffix && header) {
			suffix.className = "inline-flex items-center";
			header.append(suffix);
			if (badge) setHostBadge({ owner, portal: createPortal(<StatusBadge {...badge} />, suffix) });
		}
		if (!mount) return () => suffix?.remove();
		const controller = new AbortController();
		const container = ownerDocument.createElement("div");
		root.current.append(container);
		const footerContainer = answer && footerRoot?.current ? ownerDocument.createElement("div") : undefined;
		if (footerContainer) footerRoot!.current!.append(footerContainer);
		let cleanup: void | PluginCleanup;
		const dispose = (value: void | PluginCleanup) => { try { if (value) void Promise.resolve(value()).catch(() => {}); } catch {} };
		const release = () => {
			controller.abort();
			const value = cleanup; cleanup = undefined;
			dispose(value);
			container.remove(); suffix?.remove(); footerContainer?.remove();
		};
		const fail = () => {
			if (controller.signal.aborted) return;
			release(); setHostBadge(null); setUnavailable(true); failure.current?.();
		};
		try {
			const context = questionMountContext(snapshot, chatId, controller.signal);
			Promise.resolve(mount(container, answer ? Object.freeze({ ...context, answer: freezePluginQuestionValue(clonePluginQuestionJson(answer.answer)),
				...(grading !== undefined ? { grading } : {}), ...(!badge && suffix ? { headerContainer: suffix } : {}), ...(footerContainer ? { footerContainer } : {}),
			}) : context as never)).then(value => {
				if (controller.signal.aborted) dispose(value); else cleanup = value;
			}, fail);
		} catch { fail(); }
		return release;
	}, [owner, headerRoot, footerRoot]);
	const fallback = !mount || unavailable;
	return <>
		{hostBadge?.owner === owner && renderer && hostBadge.portal}
		{/* Keep the host root attached even during fallback so a replacement
		    generation can mount immediately; each mount still owns its child. */}
		<div ref={root} hidden={fallback} />
		{fallback && (answer
			? <>
				{snapshot.protocolVersion === 3 && <ToolContentResponse>{snapshot.input.question}</ToolContentResponse>}
				<div className="whitespace-pre-wrap text-sm">{typeof answer.answer === "string" ? answer.answer : JSON.stringify(answer.answer, null, 2)}</div>
			</>
			: <ToolContentResponse>{snapshot.input.question}</ToolContentResponse>)}
	</>;
}

export function PluginQuestionAnswered({ snapshot, answer, chatId, registration }: { snapshot: PluginSavedQuestionSnapshot; answer: PluginQuestionAnswer; chatId: string; registration?: QuestionRendererRegistration }) {
	const { t } = useI18n();
	const headerRoot = useRef<HTMLSpanElement>(null);
	const footerRoot = useRef<HTMLDivElement>(null);
	return <div data-testid="plugin-question-answered" data-plugin-mount="" className="rounded-2xl border bg-card px-4 py-3">
		<div className="mb-2 flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">{snapshot.label}<span ref={headerRoot} className="inline-flex items-center" /></div>
		<PluginQuestionPresentation snapshot={snapshot} answer={answer} chatId={chatId} registration={registration} headerRoot={headerRoot} footerRoot={footerRoot} />
		{(answer.thinking !== undefined || !!answer.images?.thinking?.length) && <ThinkingBlock
			testId="your-thinking" label={t("question.yourThinking")} text={answer.thinking ?? ""} images={answer.images?.thinking} inCard
		/>}
		<div ref={footerRoot} />
	</div>;
}
