"use client";

/**
 * A plugin's collapsible kind group in the sidebar: one door that folds a
 * row per entry (e.g. per language), each row carrying its actions (lesson,
 * practice). An action with several active variants shows one small number
 * button per variant. Open/closed is remembered per group in this browser;
 * a group starts open.
 */

import { useCallback, useEffect, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon, DumbbellIcon, PlusIcon } from "lucide-react";
import { SessionKindIcon } from "@/components/session-kind-icon";
import type { KindGroup } from "@/components/session-kind-catalog";
import type { ChatKind } from "@/src/core";

const CLOSED_GROUPS_KEY = "lh:session-kind-groups-closed";

function readClosed(): Set<string> {
	try {
		const parsed: unknown = JSON.parse(window.localStorage.getItem(CLOSED_GROUPS_KEY) ?? "[]");
		return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
	} catch { return new Set(); }
}

/** Which groups are folded. Starts with every group open (also before the
 *  browser's memory is read, so the first paint never hides a door). */
export function useClosedKindGroups(): { isOpen: (id: string) => boolean; toggle: (id: string) => void } {
	const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set());
	useEffect(() => { setClosed(readClosed()); }, []);
	const toggle = useCallback((id: string) => {
		setClosed((previous) => {
			const next = new Set(previous);
			if (next.has(id)) next.delete(id); else next.add(id);
			try { window.localStorage.setItem(CLOSED_GROUPS_KEY, JSON.stringify([...next])); } catch { /* memory is a convenience */ }
			return next;
		});
	}, []);
	return { isOpen: useCallback((id: string) => !closed.has(id), [closed]), toggle };
}

const ACTION = "inline-flex shrink-0 items-center gap-1 rounded-sm border border-border/60 px-1.5 py-0.5 text-[10.5px] uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";

export function SidebarKindGroup({ group, open, onToggle, onStart }: { group: KindGroup; open: boolean; onToggle: () => void; onStart: (kind: ChatKind) => void }) {
	const icon = group.rows[0]?.actions[0]?.kinds[0]?.kind.icon;
	return (
		<div data-testid={`kind-group-${group.id}`} className="mx-3 mb-2 shrink-0">
			<button
				type="button"
				aria-expanded={open}
				data-testid="kind-group-toggle"
				onClick={onToggle}
				className="flex min-w-0 w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
			>
				{open ? <ChevronDownIcon className="size-3 shrink-0" /> : <ChevronRightIcon className="size-3 shrink-0" />}
				<SessionKindIcon icon={icon} className="size-3" />
				<span className="min-w-0 flex-1 truncate text-left">{group.label}</span>
				<span className="shrink-0 text-muted-foreground/70">{group.rows.length}</span>
			</button>
			{open && (
				<div className="lh-plugin-scroll flex max-h-[12rem] flex-col gap-0.5 overflow-y-auto pl-[18px] pt-0.5">
					{group.rows.map((row) => (
						<div key={row.label} data-testid="kind-group-row" className="flex min-w-0 items-center gap-1.5 rounded-md py-0.5 pl-2 text-[11px] uppercase tracking-wider text-muted-foreground">
							<span className="min-w-0 flex-1 truncate" title={row.label}>{row.label}</span>
							{row.actions.map((action) => {
								const Icon = action.shape === "practice" ? DumbbellIcon : PlusIcon;
								const [only] = action.kinds;
								if (action.kinds.length === 1 && only) {
									return (
										<button key={action.label} type="button" data-testid={`new-session-kind-${only.kind.id}`} title={only.kind.label} onClick={() => onStart(only.kind.id as ChatKind)} className={ACTION}>
											<Icon className="size-3" />{action.label}
											<span className="sr-only">create a new {only.kind.label} session</span>
										</button>
									);
								}
								return (
									<span key={action.label} className={`${ACTION} hover:bg-transparent`} role="group" aria-label={`${row.label} ${action.label}`}>
										<Icon className="size-3" />{action.label}
										{action.kinds.map(({ kind, variant }) => (
											<button key={kind.id} type="button" data-testid={`new-session-kind-${kind.id}`} title={kind.label} onClick={() => onStart(kind.id as ChatKind)}
												className="rounded-sm px-1 normal-case text-muted-foreground hover:bg-accent hover:text-foreground">
												{variant}
												<span className="sr-only">create a new {kind.label} session</span>
											</button>
										))}
									</span>
								);
							})}
						</div>
					))}
				</div>
			)}
		</div>
	);
}
