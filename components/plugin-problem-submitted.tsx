"use client";

import { useEffect, useMemo, useRef, useState, type ReactPortal } from "react";
import { createPortal } from "react-dom";
import { clonePluginQuestionJson, freezePluginQuestionValue, readPluginProblemSubmission,
  type PluginProblemSnapshot, type PluginProblemSubmission, type PluginCleanup } from "@/src/core";
import type { ProblemRendererRegistration } from "./plugin-manager";
import { usePlugins } from "./plugins";
import { problemMountContext } from "./plugin-problem-dock";
import { ThinkingBlock } from "./thinking-block";
import { SubmittedImages } from "./submitted-images";
import { StatusBadge } from "./ui/status-badge";
import { readOutcomeBadge } from "./plugin-badge";
import { editorSelectionRegistration, registerSelectionSource, type ScopedSelectionSource } from "./selection-text";

export function PluginProblemSubmitted(props: { data: unknown; snapshot?: PluginProblemSnapshot | null; chatId: string; messageId?: string }) {
  const { snapshot } = usePlugins();
  const registration = props.snapshot ? snapshot.problemRenderers?.find(entry => entry.pluginId === props.snapshot!.pluginId && entry.renderer.id === props.snapshot!.typeId && entry.renderer.supportedContractVersions.includes(props.snapshot!.contractVersion)) : undefined;
  return <PluginProblemSubmittedContent {...props} registration={registration} />;
}
export function PluginProblemSubmittedContent({ data, snapshot, chatId, messageId, registration }: {
  data: unknown; snapshot?: PluginProblemSnapshot | null; chatId: string; messageId?: string; registration?: ProblemRendererRegistration;
}) {
  const submitted = readPluginProblemSubmission(data);
  return submitted ? <SubmittedBody submitted={submitted} snapshot={snapshot} chatId={chatId} messageId={messageId} registration={registration} /> : <p role="status">Problem unavailable</p>;
}
function SubmittedBody({ submitted, snapshot, chatId, messageId, registration }: { submitted: PluginProblemSubmission; snapshot?: PluginProblemSnapshot | null; chatId: string; messageId?: string; registration?: ProblemRendererRegistration }) {
  const root = useRef<HTMLDivElement>(null), header = useRef<HTMLSpanElement>(null), footer = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const [hostBadge, setHostBadge] = useState<{ owner: object; portal: ReactPortal } | null>(null);
  const bound = snapshot?.problemId === submitted.problemId && snapshot.pluginId === submitted.pluginId && snapshot.typeId === submitted.typeId && snapshot.contractVersion === submitted.contractVersion;
  const current = registration?.isCurrent?.() !== false;
  const renderer = current && bound && registration?.pluginId === snapshot.pluginId && registration.renderer.id === snapshot.typeId && registration.renderer.supportedContractVersions.includes(snapshot.contractVersion) ? registration.renderer : undefined;
  const mount = renderer?.mountSubmitted;
  const { problemId, pluginId } = submitted;
  const scope = useMemo((): ScopedSelectionSource | undefined => bound && messageId ? ({ kind: "plugin-problem", problemId, pluginId, messageId }) : undefined,
    [bound, messageId, problemId, pluginId]);
  const savedProcessing = bound && snapshot.requiresProcessing ? submitted.processing : undefined;
  const format = savedProcessing !== undefined ? renderer?.formatProcessingBadge : undefined;
  const owner = useMemo(() => ({}), [mount, format, registration, snapshot?.problemId, snapshot?.contractVersion, chatId, submitted.submittedAt]);
  useEffect(() => {
    setFailed(false);
    setHostBadge(null);
    if ((!mount && !format) || !snapshot || !root.current) return;
    if (registration?.isCurrent?.() === false) { setFailed(true); return; }
    const { ownerDocument } = root.current;
    let processing: PluginProblemSubmission["processing"];
    try {
      if (savedProcessing !== undefined) processing = freezePluginQuestionValue(clonePluginQuestionJson(savedProcessing)) as PluginProblemSubmission["processing"];
    } catch { setFailed(true); return; }
    const badge = readOutcomeBadge(format, processing, registration?.report);
    if (registration?.isCurrent?.() === false) { setFailed(true); return; }
    if (!mount && !badge) return;
    const suffix = ownerDocument.createElement("span");
    suffix.className = "inline-flex items-center";
    header.current?.append(suffix);
    if (badge) setHostBadge({ owner, portal: createPortal(<StatusBadge {...badge} />, suffix) });
    if (!mount) return () => suffix.remove();
    const controller = new AbortController(), container = ownerDocument.createElement("div"), footerContainer = ownerDocument.createElement("div");
    root.current.append(container); footer.current?.append(footerContainer);
    const selectionCurrent = () => !controller.signal.aborted && registration?.isCurrent?.() !== false;
    const offSource = scope ? registerSelectionSource(container, scope, chatId, selectionCurrent) : undefined;
    const offFooter = scope ? registerSelectionSource(footerContainer, scope, chatId, selectionCurrent) : undefined;
    let cleanup: void | PluginCleanup;
    const dispose = (fn: void | PluginCleanup) => { try { if (fn) void Promise.resolve(fn()).catch(() => {}); } catch {} };
    const release = () => { controller.abort(); offSource?.(); offFooter?.(); const fn = cleanup; cleanup = undefined; dispose(fn); container.remove(); suffix.remove(); footerContainer.remove(); };
    const fail = () => { if (!controller.signal.aborted) { release(); setHostBadge(null); setFailed(true); } };
    try {
      Promise.resolve(mount(container, Object.freeze({ ...problemMountContext(snapshot, chatId, controller.signal),
        ...(scope && registration?.allowEditorSelection ? { registerEditorSelection: editorSelectionRegistration({
          container, scope, sessionId: chatId, signal: controller.signal, current: selectionCurrent,
        }) } : {}),
        submission: freezePluginQuestionValue(clonePluginQuestionJson(submitted.submission)),
        ...(processing !== undefined ? { processing } : {}), ...(!badge ? { headerContainer: suffix } : {}), footerContainer,
      }))).then(value => { if (controller.signal.aborted) dispose(value); else cleanup = value; }, fail);
    } catch { fail(); }
    return release;
  }, [owner, scope]);
  return <div data-testid="plugin-problem-submitted" className="rounded-2xl border bg-card px-4 py-3">
    <div className="mb-2 flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">{snapshot?.label ?? "Problem"}<span ref={header} className="inline-flex items-center" /></div>
    {hostBadge?.owner === owner && current && hostBadge.portal}
    <div ref={root} hidden={!mount || failed} />
    {(!mount || failed) && <div className="whitespace-pre-wrap text-sm">{typeof submitted.submission === "string" ? submitted.submission : JSON.stringify(submitted.submission, null, 2)}
      {submitted.processing && <pre className="mt-2 overflow-auto text-xs">{JSON.stringify(submitted.processing, null, 2)}</pre>}
    </div>}
    <SubmittedImages images={submitted.images?.submission} />
    {(submitted.thinking !== "" || !!submitted.images?.thinking?.length) && <ThinkingBlock label="YOUR THINKING" text={submitted.thinking} images={submitted.images?.thinking} inCard />}
    <div ref={footer} />
  </div>;
}
