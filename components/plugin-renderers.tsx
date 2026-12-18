"use client";

import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { QUESTION_TOOLS, type ArtifactPartProps, type LhViewPart, type PluginCodeBlockProps, type PluginToolRenderProps } from "@/src/core";
import { usePlugins } from "@/components/plugins";
import { type CodeBlockRegistration, type PluginSnapshot, type ToolRendererRegistration, type PluginMount } from "@/components/plugin-manager";
import { artifactRenderers, artifactToolDisplay } from "@/components/artifacts";
import { LiveToolCard } from "@/components/artifacts/live-tool-card";
import { ToolCallCard } from "@/components/artifacts/tool-call-card";
import { DispatchCard } from "@/components/artifacts/dispatch-card";
import { JobsContext, pluginJobCallIds } from "@/components/jobs-context";

/** The Markdown dispatch uses this same exclusive built-in language. */
export const BUILTIN_MERMAID_LANGUAGE = "mermaid";

/** Only actual exclusive presentation claims: not every backend/internal tool.
 * A function avoids eager access across the existing artifact/chat module cycle. */
export function reservedToolRendererNames(): string[] {
	return [...new Set([...Object.keys(artifactRenderers), ...QUESTION_TOOLS, "plan_init"])];
}

function RendererMount({ registration, mount, label, fallback, corner, markdown }: {
	registration: CodeBlockRegistration | ToolRendererRegistration;
	mount: PluginMount;
	label: string;
	fallback: ReactNode;
	corner?: ReactNode;
	markdown?: string;
}) {
	const { manager } = usePlugins();
	const container = useRef<HTMLDivElement>(null);
	const [failure, setFailure] = useState<{ mount: PluginMount; error: string }>();
	const failed = failure?.mount === mount;
	useEffect(() => {
		if (!manager || !container.current) return;
		return manager.mountRenderer(registration, mount, container.current, error => setFailure({ mount, error }));
	}, [manager, registration, mount]);
	if (!manager || failed) return <>
		{failed && <p role="alert" className="text-xs text-destructive">{label}: {failure.error}</p>}
		{fallback}
	</>;
	const body = <div ref={container} data-plugin-renderer={label} data-selection-markdown={markdown} className="min-w-0" />;
	// Use a host-owned column; a floating corner could cover the plugin's
	// diagram or controls, and a failed renderer has its own fallback copy.
	return corner ? <div className="group/md grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2">{body}{corner}</div> : body;
}

export function PluginCodeBlock({ language, source, meta, incomplete, fallback, corner, getMarkdown }: Omit<PluginCodeBlockProps, "signal"> & {
	fallback: ReactNode;
	corner?: ReactNode;
	getMarkdown?: () => string;
}) {
	const { snapshot } = usePlugins();
	const registration = snapshot.codeBlocks.find(entry => entry.renderer.language === language);
	const mount = useMemo<PluginMount>(() => (container, signal) => registration?.renderer.mount(container, { language, source, meta, incomplete, signal }),
		[registration, language, source, meta, incomplete]);
	if (!registration) return <>{fallback}</>;
	return <RendererMount registration={registration} mount={mount} label={`Plugin code block (${language})`} fallback={fallback} corner={corner} markdown={getMarkdown?.()} />;
}

/** Preserve native text (and an honest image attachment note) when no details
 * payload exists. Never serialize image bytes/base64 into the transcript. */
export function nativeToolResultText(result: PluginToolRenderProps["result"]): string | undefined {
	if (!result) return;
	return result.content.map(block => block.type === "text" ? block.text : `[Image attached to the model: ${block.mimeType}]`).join("\n");
}

export function toolFallbackPart(part: LhViewPart): ArtifactPartProps["part"] {
	return {
		...part, type: part.type, state: part.state ?? "input-available", toolCallId: part.toolCallId ?? "",
		output: part.output ?? part.result?.details ?? nativeToolResultText(part.result),
	};
}

/** Ordinary tools retain the expandable trace; accepted background calls use
 * the native dispatch/status card. Custom renderers replace either default body.
 * Disabled, failed, or uninstalled renderers never make native results vanish. */
export function PluginToolRenderer({ part, fallback: suppliedFallback, registration, dispatched = false }: {
	part: LhViewPart; fallback?: ReactNode; registration?: ToolRendererRegistration; dispatched?: boolean;
}) {
	const toolName = part.type.slice("tool-".length);
	const background = part.background as PluginToolRenderProps["background"];
	const pluginId = background?.pluginId, taskId = background?.taskId, status = background?.status;
	const content = part.result?.content, details = part.result?.details, isError = part.result?.isError;
	const mount = useMemo<PluginMount>(() => (container, signal) => {
		if (!registration || !isToolState(part.state)) return;
		return registration.renderer.mount(container, {
			toolName, toolCallId: part.toolCallId ?? "", input: part.input, state: part.state,
			output: part.output, errorText: part.errorText,
			...(content ? { result: { content, details, isError: isError ?? false } } : {}),
			...(pluginId !== undefined && taskId !== undefined && status !== undefined ? { background: { pluginId, taskId, status } } : {}), signal,
		});
	}, [registration, toolName, part.toolCallId, part.input, part.state, part.output, part.errorText, content, details, isError, pluginId, taskId, status]);
	const fallback = suppliedFallback ?? (dispatched
		? <DispatchCard kind="plugin" toolCallId={part.toolCallId ?? ""} />
		: <ToolCallCard part={toolFallbackPart(part)} />);
	if (!registration || !isToolState(part.state)) return fallback;
	return <RendererMount registration={registration} mount={mount} label={`Plugin tool (${toolName})`} fallback={fallback} />;
}

function pluginToolPresentation(part: LhViewPart, registrations: PluginSnapshot["toolRenderers"], jobs: React.ContextType<typeof JobsContext>) {
	const registration = isToolState(part.state)
		? registrations.find(entry => entry.renderer.toolName === part.type.slice("tool-".length))
		: undefined;
	// Native ACK details identify dispatch even before the jobs feed catches up.
	// A later synthetic result must not turn back into its original dispatch.
	const ack = part.result?.details as { jobId?: unknown; dispatched?: unknown } | null | undefined;
	const dispatched = !part.background && part.state === "output-available" && !part.result?.isError && (
		(ack !== null && typeof ack === "object" && typeof ack.jobId === "string" && ack.dispatched === true) ||
		(part.toolCallId !== undefined && pluginJobCallIds(jobs).has(part.toolCallId))
	);
	return { registration, dispatched };
}

function isToolState(state: unknown): state is PluginToolRenderProps["state"] {
	return state === "input-streaming" || state === "input-available" || state === "output-available" || state === "output-error";
}

function builtinToolPresentation(part: LhViewPart) {
	const toolName = part.type.slice("tool-".length);
	const Builtin = Object.hasOwn(artifactRenderers, toolName) ? artifactRenderers[toolName] : undefined;
	const reserved = Builtin || toolName === "plan_init" || (QUESTION_TOOLS as readonly string[]).includes(toolName);
	if (!reserved) return;
	const display = Builtin ? artifactToolDisplay(Builtin, part) : "plain-tool";
	const Renderer = part.state === "input-streaming" ? LiveToolCard : Builtin ?? null;
	return { Renderer, display, trace: Builtin === ToolCallCard };
}

/** Divider rules also count invisible calls as plain. Only actual technical
 * traces belong inside Thinking, never a renderer, dispatch or retry line. */
export function transcriptToolPresentation(part: LhViewPart, registrations: PluginSnapshot["toolRenderers"], jobs: React.ContextType<typeof JobsContext>, key?: number): {
	display: "plain-tool" | "visible"; groupable: boolean; node: ReactNode;
} {
	if (part.pluginQuestion) return { display: "visible", groupable: false, node: <p key={key} role="status" className="text-xs text-muted-foreground">Question unavailable</p> };
	if (!part.type.startsWith("tool-") || part.pluginProblem) return { display: "visible", groupable: false, node: null };
	const groupable = isToolState(part.state) && part.state !== "output-error" &&
		!part.result?.isError && typeof part.errorText !== "string" && !part.background;
	const builtin = builtinToolPresentation(part);
	if (builtin) {
		const { Renderer, display, trace } = builtin;
		return { display, groupable: groupable && trace, node: Renderer ? <Renderer key={key} part={part as ArtifactPartProps["part"]} /> : null };
	}
	const { registration, dispatched } = pluginToolPresentation(part, registrations, jobs);
	const plain = !registration && !dispatched;
	return { display: plain ? "plain-tool" : "visible", groupable: plain && groupable,
		node: <PluginToolRenderer key={key} part={part} registration={registration} dispatched={dispatched} /> };
}

/** Standalone callers and the full transcript choose the same card. */
export function ToolPartRenderer({ part }: { part: LhViewPart }) {
	const { snapshot } = usePlugins();
	const jobs = useContext(JobsContext);
	return transcriptToolPresentation(part, snapshot.toolRenderers, jobs).node;
}
