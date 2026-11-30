"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { PanelLeftIcon } from "lucide-react";
import { SurfaceRegion, usePageSurfaceBoundary } from "./plugin-surfaces";
import { useInteractionLayer } from "./interaction-layers";
import { usePopoverDismiss } from "./popover-dismiss";
import { PluginGraphActions } from "./plugin-chrome";
import { TopBar } from "@/components/top-bar";
import { buildGraphModel, groupKey } from "@/components/graph/graph-model";
import { GraphStage, type GraphStageApi } from "@/components/graph/graph-stage";
import { ClaimPanel, Tex } from "@/components/graph/claim-panel";
import { GroupPanel } from "@/components/graph/group-panel";
import { texPlain } from "@/components/graph/inline-tex";
import { useGraphSnapshot } from "@/components/graph/use-graph-snapshot";
import { fieldBranches, fieldGroupOf, useFieldTags } from "@/components/graph/use-field-tags";
import { usePracticeLaunch } from "@/components/practice/use-practice-launch";
import { seedVideo } from "@/components/videos/video-seed";
import { kbdEventForAction } from "@/src/core";

const PANEL_KEY = "jlt:graph-fields-open";

function readPanelOpen(): boolean {
	try { return window.localStorage.getItem(PANEL_KEY) !== "0"; } catch { return true; }
}

/** The knowledge graph at /graph. */
export function GraphScreen({ initialConfigured = true }: { initialConfigured?: boolean; rendering?: boolean }) {
	const pathname = usePathname();
	const bodyRef = useRef<HTMLDivElement>(null);
	const surfaceTarget = usePageSurfaceBoundary({ active: pathname === "/graph", viewKey: "/graph", bodyRef });
	const { snapshot, failed, refresh } = useGraphSnapshot();
	const fields = useFieldTags();
	const model = useMemo(() => (snapshot && (fields.view || fields.failed) ? buildGraphModel(snapshot, fields.view ? fieldGroupOf(fields.view) : undefined) : null), [snapshot, fields.view, fields.failed]);
	const branches = useMemo(() => (fields.view ? fieldBranches(fields.view) : undefined), [fields.view]);
	const api = useRef<GraphStageApi | null>(null);
	const launch = usePracticeLaunch(initialConfigured);
	const topicFor = (ids: string[], label: string) => [{ label, claimIds: ids }];
	const router = useRouter();
	const makeVideo = (ids: string[], label: string, from: string) => {
		seedVideo({ sources: [{ kind: "claims", label, claimIds: ids }], from });
		router.push("/videos/new");
	};

	const [panelOpen, setPanelOpen] = useState(true);
	useEffect(() => { setPanelOpen(readPanelOpen()); }, []);
	const togglePanel = useCallback(() => setPanelOpen((open) => {
		try { window.localStorage.setItem(PANEL_KEY, open ? "0" : "1"); } catch { /* per-viewer convenience only */ }
		return !open;
	}), []);
	useEffect(() => {
		const name = kbdEventForAction("toggle-fields-panel");
		window.addEventListener(name, togglePanel);
		return () => window.removeEventListener(name, togglePanel);
	}, [togglePanel]);

	const [selected, setSelected] = useState<string | null>(null);
	const [groupPath, setGroupPath] = useState<string[] | null>(null);
	const [crumb, setCrumb] = useState<string[]>([]);
	const group = useMemo(() => (groupPath && model ? model.groups.find((g) => g.key === groupKey(groupPath)) ?? null : null), [groupPath, model]);
	const spotlight = useMemo(() => (group ? new Set(group.members) : null), [group]);
	useEffect(() => { if (selected && model && !model.byId.has(selected)) setSelected(null); }, [model, selected]);
	useEffect(() => { if (groupPath && model && !group) setGroupPath(null); }, [model, group, groupPath]);

	// Esc closes the claim panel first, then the group spotlight.
	const claimRef = useRef<HTMLDivElement>(null);
	const groupRef = useRef<HTMLDivElement>(null);
	useInteractionLayer({ kind: "view", enabled: group !== null, rootRef: groupRef, onClose: () => { setGroupPath(null); return "closed"; } });
	useInteractionLayer({ kind: "view", enabled: selected !== null, rootRef: claimRef, onClose: () => { setSelected(null); return "closed"; } });

	const goGroup = (path: string[]) => { setCrumb(path); api.current?.flyToGroup(path); };
	const selectGroup = (path: string[] | null) => {
		setGroupPath(path);
		setSelected(null);
		if (path) goGroup(path);
	};
	const openClaim = (id: string, fly = false) => {
		setSelected(id);
		if (!fly) return;
		const claim = model?.byId.get(id);
		if (claim) setCrumb(claim.group);
		api.current?.flyToClaim(id);
	};

	// /graph?claim=<id> (practice results' "Tests these claims") opens that claim.
	const search = useSearchParams();
	const linked = search?.get("claim") ?? null; // null outside the app router (tests)
	const linkedDone = useRef<string | null>(null);
	useEffect(() => {
		if (!linked || !model || linkedDone.current === linked || !model.byId.has(linked)) return;
		linkedDone.current = linked;
		const t = window.setTimeout(() => openClaim(linked, true), 300); // after the first layout settles
		return () => window.clearTimeout(t);
	});

	const empty = model !== null && model.claims.length === 0;
	return (
		<div className="flex h-dvh flex-col">
			<TopBar>
				<button type="button" aria-label="Fields panel" aria-pressed={panelOpen} title="Fields panel (⌘⇧F)" onClick={togglePanel}
					className={`flex size-7 items-center justify-center rounded-sm transition-colors hover:bg-jlt-hover hover:text-foreground ${panelOpen ? "text-foreground" : "text-jlt-mute"}`}>
					<PanelLeftIcon aria-hidden="true" className="size-4" />
				</button>
				<nav aria-label="Breadcrumb" data-testid="graph-breadcrumb" className="flex min-w-0 items-center font-ui text-[13px]">
					<button type="button" onClick={() => { setCrumb([]); api.current?.fit(); }}
						className={crumb.length === 0 ? "font-medium text-foreground" : "text-jlt-mute transition-colors hover:text-foreground"}>Knowledge graph</button>
					{crumb.map((segment, i) => (
						<span key={`${i}:${segment}`} className="flex min-w-0 items-center">
							<span aria-hidden="true" className="mx-1.5 text-jlt-faint">/</span>
							<button type="button" onClick={() => goGroup(crumb.slice(0, i + 1))}
								className={`truncate ${i === crumb.length - 1 ? "font-medium text-foreground" : "text-jlt-mute transition-colors hover:text-foreground"}`}>{segment}</button>
						</span>
					))}
				</nav>
				<span className="flex-1" />
				<PluginGraphActions />
				{model && !empty && <FindClaim model={model} onPick={(id) => openClaim(id, true)} />}
			</TopBar>
			<div ref={bodyRef} className="relative flex min-h-0 flex-1">
				{panelOpen && model && !empty && (
					<div ref={groupRef} className="h-full">
						<GroupPanel model={model} group={group} title={fields.view ? "Fields" : "Sources"} branches={branches} onSelectGroup={selectGroup} onOpenClaim={(id) => openClaim(id, true)}
							onPractice={(ids) => launch.openForm(topicFor(ids, group?.name ?? "These claims"), group ? `${group.name} in the Fields panel` : undefined)}
							onQuiz={(ids) => void launch.quickQuiz(topicFor(ids, group?.name ?? "These claims"))}
							onVideo={(ids) => makeVideo(ids, group?.name ?? "These claims", group ? `${group.name} in the Fields panel` : "the graph")} />
					</div>
				)}
				<main data-testid="graph-main" className="relative min-w-0 flex-1">
					{model && !empty && (
						<GraphStage model={model} selected={selected} spotlight={spotlight} apiRef={api}
							onSelect={(id) => setSelected(id)}
							onGroupClick={goGroup}
							onLevelChange={(level) => { if (level === 1) setCrumb([]); }} />
					)}
					{empty && <p data-testid="graph-empty" className="absolute inset-0 flex items-center justify-center font-ui text-sm text-jlt-mute">Nothing here yet. Claims appear as you learn.</p>}
					{failed && !model && (
						<p role="alert" className="absolute inset-0 flex items-center justify-center gap-2 font-ui text-sm text-jlt-mute">
							Couldn&apos;t load the graph.<button type="button" onClick={refresh} className="text-foreground underline-offset-2 hover:underline">Retry</button>
						</p>
					)}
				</main>
				{selected && model && (
					<div ref={claimRef} className="h-full">
						<ClaimPanel model={model} id={selected} onOpen={(id) => setSelected(id)} onClose={() => setSelected(null)}
							onDeleted={(_ids, graphRevision) => {
								setSelected(null);
								window.dispatchEvent(new CustomEvent("lh:graph-revision", { detail: { graphRevision } }));
							}}
							onPractice={(ids) => {
								const name = texPlain(model.byId.get(ids[0]!)?.name ?? "This claim");
								launch.openForm(topicFor(ids, name), `the claim "${name}"`);
							}}
							onVideo={(ids) => {
								const name = texPlain(model.byId.get(ids[0]!)?.name ?? "This claim");
								makeVideo(ids, name, `the claim "${name}"`);
							}} />
					</div>
				)}
				<SurfaceRegion target={surfaceTarget} />
			</div>
			<footer className="flex h-[26px] shrink-0 items-center justify-end gap-[18px] border-t border-border px-3.5 font-mono text-[11px] text-jlt-faint">
				{model && !empty && <>
					<span>{`${model.claims.length} ${model.claims.length === 1 ? "claim" : "claims"}`}</span>
					<span>{`${model.args.length} ${model.args.length === 1 ? "link" : "links"}`}</span>
				</>}
			</footer>
			{launch.dialog}
		</div>
	);
}

/** ⌘F on the graph: find a claim by its name or statement. */
function FindClaim({ model, onPick }: { model: ReturnType<typeof buildGraphModel>; onPick: (id: string) => void }) {
	const [query, setQuery] = useState("");
	const [open, setOpen] = useState(false);
	const [active, setActive] = useState(0);
	const rootRef = useRef<HTMLDivElement>(null);
	const listRef = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const index = useMemo(() => model.claims.map((c) => ({ id: c.id, statement: c.statement, text: texPlain(`${c.name} ${c.statement}`).toLowerCase() })), [model]);
	const q = query.trim().toLowerCase();
	const matches = q ? index.filter((c) => c.text.includes(q)).slice(0, 8) : [];
	const close = useCallback(() => setOpen(false), []);
	usePopoverDismiss(rootRef, open && matches.length > 0, close, { layerRootRef: listRef });
	useEffect(() => {
		const focus = () => inputRef.current?.focus();
		const name = kbdEventForAction("find");
		window.addEventListener(name, focus);
		return () => window.removeEventListener(name, focus);
	}, []);
	const pick = (id: string) => { onPick(id); setOpen(false); setQuery(""); inputRef.current?.blur(); };
	return (
		<div ref={rootRef} className="relative">
			<input ref={inputRef} type="search" value={query} placeholder="Find a claim" aria-label="Find a claim"
				onChange={(e) => { setQuery(e.target.value); setActive(0); setOpen(true); }}
				onFocus={() => setOpen(true)}
				onKeyDown={(e) => {
					if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, matches.length - 1)); }
					else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
					else if (e.key === "Enter" && matches[active]) { e.preventDefault(); pick(matches[active]!.id); }
					else if (e.key === "Escape" && query) { e.preventDefault(); e.stopPropagation(); setQuery(""); }
				}}
				className="h-7 w-56 rounded-sm border border-border bg-jlt-sunk px-2.5 font-ui text-xs text-foreground placeholder:text-jlt-faint focus:border-jlt-faint focus:outline-none" />
			{open && matches.length > 0 && (
				<div ref={listRef} role="listbox" aria-label="Matching claims" className="lh-pop absolute top-full right-0 z-30 mt-1.5 flex w-96 flex-col gap-0.5 rounded-lg border bg-card p-1">
					{matches.map((m, i) => (
						<button key={m.id} type="button" role="option" aria-selected={i === active} onMouseEnter={() => setActive(i)} onClick={() => pick(m.id)}
							className={`rounded-sm px-2 py-1.5 text-left ${i === active ? "bg-jlt-active" : ""}`}>
							<Tex text={m.statement} className="line-clamp-2 font-prose text-sm text-jlt-strong" />
						</button>
					))}
				</div>
			)}
		</div>
	);
}
