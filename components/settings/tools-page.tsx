"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ToolView } from "@/src/core";
import { Button } from "@/components/ui/button";
import { useNotifyHub } from "@/components/server-events";
import { SetupFailed, useRequestFeature, useRuntimeStatus } from "@/components/runtime-status";
import type { RuntimeStatus } from "@/src/server/runtime/setup";
import { SettingsRow } from "./controls";

/** Settings → Tools: every download the app needs, each downloaded or pointed at your own copy
 *  (checked before it's used). */

const INPUT = "h-7 min-w-0 flex-1 rounded-sm border border-border bg-background px-1.5 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/50";

/** The rows, refetched when setup changes (a download lands, a check fails). */
function useTools(): [ToolView[] | null, (items: ToolView[]) => void] {
	const hub = useNotifyHub();
	const [items, setItems] = useState<ToolView[] | null>(null);
	const seq = useRef(0);
	const set = useCallback((next: ToolView[]) => { seq.current++; setItems(next); }, []);
	const load = useCallback(() => {
		const mine = ++seq.current;
		fetch("/api/tools", { cache: "no-store" })
			.then((r) => (r.ok ? (r.json() as Promise<{ items: ToolView[] }>) : null))
			.then((d) => { if (d && mine === seq.current) setItems(d.items); })
			.catch(() => { /* keep the last rows */ });
	}, []);
	useEffect(() => {
		load();
		if (!hub) return;
		const offEvent = hub.subscribe("runtime-changed", load);
		const offResync = hub.onResync(load);
		return () => { offEvent(); offResync(); };
	}, [hub, load]);
	return [items, set];
}

async function send(method: "PUT" | "DELETE", body: unknown): Promise<{ items?: ToolView[]; problem?: string; error?: string }> {
	try {
		const res = await fetch("/api/tools", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
		return (await res.json().catch(() => ({ error: `Request failed (${res.status}).` }))) as { items?: ToolView[]; problem?: string; error?: string };
	} catch {
		return { error: "Couldn't reach the app's server." };
	}
}

function stateText(tool: ToolView, runtime: RuntimeStatus | null): string {
	if (tool.state === "downloaded") return "Downloaded ✓";
	if (tool.state === "yours") return `Yours: ${tool.path ?? ""}${tool.ok ? " ✓" : ""}`;
	return runtime?.stage[tool.feature] === "setting-up" ? `Setting up… (${runtime.percent[tool.feature]}%)` : "Not set up";
}

function ToolRow({ tool, runtime, onItems }: { tool: ToolView; runtime: RuntimeStatus | null; onItems: (items: ToolView[]) => void }) {
	const { pending: requesting, request } = useRequestFeature(tool.feature);
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState("");
	const [busy, setBusy] = useState(false);
	const [note, setNote] = useState<string | null>(null);
	const check = () => { if (draft.trim()) void apply("PUT", { item: tool.item, path: draft.trim() }); };
	const settingUp = tool.state === "not-set-up" && runtime?.stage[tool.feature] === "setting-up";
	const apply = async (method: "PUT" | "DELETE", body: unknown) => {
		setBusy(true);
		setNote(null);
		const r = await send(method, body);
		setBusy(false);
		if (r.items) { onItems(r.items); setEditing(false); return; }
		setNote(r.problem ? `${tool.label}: ${r.problem}` : r.error ?? null);
	};
	return (
		<div>
			<SettingsRow
				label={tool.label}
				testid={`tool-${tool.item}`}
				hint={
					<>
						<span className="block">{stateText(tool, runtime)}</span>
						{tool.state === "yours" && !tool.ok && tool.problem && <span className="block">{`${tool.label}: ${tool.problem}`}</span>}
						{tool.failure && <SetupFailed reason={tool.failure} />}
						{note && <span role="alert" className="block">{note}</span>}
					</>
				}
			>
				<span className="flex shrink-0 gap-1.5">
					{tool.state === "yours" ? (
						<Button type="button" size="xs" variant="outline" className="cursor-pointer" disabled={busy} onClick={() => void apply("DELETE", { item: tool.item })}>Use download</Button>
					) : (
						<>
							{tool.state === "not-set-up" && !settingUp && <Button type="button" size="xs" variant="outline" className="cursor-pointer" disabled={requesting} onClick={request}>Download</Button>}
							<Button type="button" size="xs" variant="outline" className="cursor-pointer" aria-expanded={editing} onClick={() => { setDraft(""); setNote(null); setEditing((on) => !on); }}>Use mine…</Button>
						</>
					)}
				</span>
			</SettingsRow>
			{editing && tool.state !== "yours" && (
				<div className="flex gap-1.5 border-b border-border py-2.5">
					<input type="text" aria-label={`${tool.label} path`} defaultValue="" onInput={(e) => setDraft(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === "Enter") check(); }} className={INPUT} />
					<Button type="button" size="xs" variant="outline" className="cursor-pointer" disabled={busy || !draft.trim()} onClick={check}>Check & use</Button>
				</div>
			)}
		</div>
	);
}

export function ToolsPage() {
	const [items, setItems] = useTools();
	const runtime = useRuntimeStatus();
	return (
		<div data-testid="group-tools">
			{items?.map((tool) => <ToolRow key={tool.item} tool={tool} runtime={runtime} onItems={setItems} />)}
			<p className="mt-3 text-[12.5px] text-jlt-mute">(uv and Python are only fetched when a Python env has to be built for you.)</p>
		</div>
	);
}
