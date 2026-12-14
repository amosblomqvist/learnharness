"use client";

import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { useT, translateEn, type Translate } from "@/components/i18n";
import { cn } from "@/lib/utils";
import { Toggle } from "./controls";

/** The display name of a prompt segment. The catalog first (a localized
 *  name per shipped path); an unknown/new path falls back to the EN
 *  derivation from the filename — the raw-key miss is the loud signal. */
export function promptSegmentName(path: string, translate: Translate = translateEn): string {
	const key = `settings.agent.segmentNames.${path.replace(/\.[^.]+$/, "").replace(/[-/.]+/g, "_")}`;
	const name = translate(key);
	if (name !== key) return name;
	const derived = (path.split("/").at(-1) ?? "").replace(/\.[^.]+$/, "").replace(/^[\d-]+/, "").replace(/-+/g, " ");
	return derived.charAt(0).toUpperCase() + derived.slice(1);
}

export function PromptSegmentRow({ path, usageHint, hasOverride, enabled, busy, switching, error, onView, onEdit, onToggle }: {
	path: string;
	usageHint?: string;
	hasOverride: boolean;
	enabled: boolean;
	busy: boolean;
	switching: boolean;
	error?: string;
	onView: (row: HTMLDivElement) => void;
	onEdit: (row: HTMLDivElement) => void;
	onToggle: (enabled: boolean) => void;
}) {
	const t = useT();
	const name = promptSegmentName(path, t);
	const row = useRef<HTMLDivElement>(null);
	return <div ref={row} role="group" aria-label={name} tabIndex={-1} data-testid={`prompt-segment-${path}`} className="border-t border-border/50 py-2 font-ui focus-visible:outline-1 focus-visible:outline-ring">
		<div data-testid={`prompt-row-${path}`} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
			<div className="min-w-0 flex-1 basis-44">
				<p className="font-prose text-(length:--lh-prose-size) text-foreground">{name}</p>
				{usageHint && <p className="mt-0.5 text-xs text-muted-foreground">{usageHint}</p>}
			</div>
			<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
				<Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => { if (row.current) onView(row.current); }}>{t("settings.agent.promptsViewDefault")}</Button>
				<Button type="button" size="xs" variant="outline" className={cn("min-w-[17ch]", switching && !busy && "disabled:opacity-100")} disabled={busy || switching} onClick={() => { if (row.current) onEdit(row.current); }}>
					{hasOverride ? t("settings.agent.promptsEditOverride") : t("settings.agent.promptsAddOverride")}
				</Button>
				<div className="flex items-center gap-2 sm:ml-2">
					<span className="min-w-[20ch] text-xs text-muted-foreground">{t("settings.agent.promptsInUse")}<span className="text-foreground">{enabled ? t("settings.agent.promptsYourVersion") : t("settings.agent.promptsDefaultVersion")}</span></span>
					<span className={cn("flex", !hasOverride && "opacity-40")}>
						<Toggle label={t("settings.agent.promptsToggleLabel", { name })} title={t("settings.agent.promptsToggleTitle")} checked={enabled} disabled={!hasOverride || busy || switching} onChange={onToggle} />
					</span>
				</div>
			</div>
		</div>
		{error && <p role="alert" className="mt-1 text-xs text-error">{error}</p>}
	</div>;
}
