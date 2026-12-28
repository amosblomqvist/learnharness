"use client";

/**
 * Session-kind chrome shared by the sidebar, home and the session views
 * (session/record kinds stage C, owner C1/C3): a plugin kind's optional SVG
 * icon (puzzle fallback, the plugin-action rule) and the live kind catalog.
 */

import { useTranslate } from "./language.ts";
import { useMemo } from "react";
import { DumbbellIcon, PuzzleIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { usePlugins } from "@/components/plugins";
import { kindCatalog, sessionKindOf, type KindCatalog } from "@/components/session-kind-catalog";
import { isPluginSessionKindId, type ChatKind, type PluginSessionKindSummary } from "@/src/core";

export function SessionKindIcon({ icon, label, className }: { icon?: string; label?: string; className?: string }) {
	return icon
		? <span role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} className={cn("inline-flex shrink-0 items-center justify-center [&>svg]:size-full", className)} dangerouslySetInnerHTML={{ __html: icon }} />
		: <PuzzleIcon aria-label={label} aria-hidden={label ? undefined : true} className={cn("shrink-0", className)} />;
}

/** The session top bar names the exact kind, independently of its lifecycle shape. */
export function SessionKindTag({ kind, initialAppearance }: { kind: ChatKind; initialAppearance?: Pick<PluginSessionKindSummary, "label" | "icon"> }) {
	const tr = useTranslate();
	const catalog = useKindCatalog();
	const nativePractice = kind === "practice";
	if (!nativePractice && !isPluginSessionKindId(kind)) return null;
	const plugin = nativePractice ? undefined : sessionKindOf(catalog, kind) ?? (catalog.ready ? undefined : initialAppearance);
	if (!nativePractice && !plugin && !catalog.ready) return null;
	const label = nativePractice ? "Practice" : plugin?.label;
	return (
		<span data-testid="session-kind-tag" data-session-plugin-kind-label={plugin ? "" : undefined}
			className={cn("pointer-events-none flex select-none items-center gap-1 text-xs font-medium uppercase tracking-wide text-muted-foreground",
				plugin ? "min-w-3 max-w-48 shrink" : "shrink-0")}>
			{nativePractice ? <DumbbellIcon aria-hidden className="size-3 shrink-0" />
				: <SessionKindIcon icon={plugin?.icon} label={plugin ? undefined : tr("Plugin session (plugin unavailable)")} className="size-3" />}
			{label && <span className="truncate">{label}</span>}
		</span>
	);
}

/** The live catalog over the plugin snapshot (empty without a provider). */
export function useKindCatalog(): KindCatalog {
	const { snapshot } = usePlugins();
	return useMemo(() => kindCatalog(snapshot), [snapshot]);
}
