"use client";

import { useTranslate } from "./language.ts";
import { useEffect, useMemo, useRef, useState, type ReactPortal } from "react";
import { createPortal } from "react-dom";
import { copyImmutableData, type PluginCleanup, type PluginConcludedProblemData, type selectedPracticeHistoryOf } from "@/src/core";
import { ToolContentResponse } from "./ai-elements/message";
import { readOutcomeBadge } from "./plugin-badge";
import { usePlugins } from "./plugins";
import { StatusBadge } from "./ui/status-badge";

type Accepted = NonNullable<ReturnType<typeof selectedPracticeHistoryOf>>["accepted"][number];

export function PluginPracticeConclusion({ statement, data, chatId }: { statement: string; data?: Accepted; chatId: string }) {
	const tr = useTranslate();
  const { snapshot } = usePlugins();
  const registration = data && snapshot.concludeRenderers?.find(entry => entry.pluginId === data.close.pluginId &&
    entry.renderer.id === data.close.typeId && entry.renderer.supportedContractVersions.includes(data.close.contractVersion));
  const current = !!registration && registration.isCurrent?.() !== false;
  const root = useRef<HTMLDivElement>(null), header = useRef<HTMLSpanElement>(null);
  const [badge, setBadge] = useState<{ owner: object; portal: ReactPortal } | null>(null);
  const owner = useMemo(() => ({}), [registration, data, chatId]);
  useEffect(() => {
    setBadge(null);
    if (!data || !registration || registration.isCurrent?.() === false || !root.current || !header.current) return;
    const { pose, close } = data;
    const canonical = copyImmutableData({ chatId, problemId: close.problemId,
      problem: { typeId: pose.snapshot.typeId, contractVersion: pose.snapshot.contractVersion, occurrence: pose.occurrence, input: pose.snapshot.input },
      conclusion: { typeId: close.typeId, contractVersion: close.contractVersion, occurrence: close.occurrence, input: close.input },
    }) as unknown as PluginConcludedProblemData;
    const format = registration.renderer.formatConclusionBadge;
    const formatted = readOutcomeBadge<unknown>(format ? input => format(input as typeof canonical.conclusion.input) : undefined, canonical.conclusion.input, registration.report);
    if (registration.isCurrent?.() === false) return;
    const container = root.current.ownerDocument.createElement("div"), suffix = root.current.ownerDocument.createElement("span");
    suffix.className = "inline-flex items-center";
    root.current.append(container);
    header.current.append(suffix);
    if (formatted) setBadge({ owner, portal: createPortal(<StatusBadge {...formatted} />, suffix) });
    const controller = new AbortController();
    let cleanup: void | PluginCleanup;
    const dispose = (fn: void | PluginCleanup) => { try { if (fn) void Promise.resolve(fn()).catch(() => {}); } catch {} };
    const release = () => {
      controller.abort(); const fn = cleanup; cleanup = undefined; dispose(fn); container.remove(); suffix.remove();
    };
    const fail = (error: unknown) => {
      if (controller.signal.aborted) return;
      try { registration.report?.(error); } finally { release(); setBadge(null); }
    };
    try {
      Promise.resolve(registration.renderer.mountConcluded?.(container, Object.freeze({ ...canonical, signal: controller.signal,
        ...(!formatted ? { headerContainer: suffix } : {}),
      }))).then(fn => { if (controller.signal.aborted) dispose(fn); else cleanup = fn; }, fail);
    } catch (error) { fail(error); }
    return release;
  }, [owner]);
  return <div data-testid="plugin-practice-conclusion" data-plugin-mount="" className="lh-card-enter rounded-xl border bg-card p-4">
    <div className="mb-1 flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
      {tr("Concluded")}<span ref={header} className="inline-flex items-center" />{current && badge?.owner === owner && badge.portal}
    </div>
    <div className="lh-prose text-[15px]"><ToolContentResponse>{statement}</ToolContentResponse></div>
    <div ref={root} hidden={!current} />
  </div>;
}
