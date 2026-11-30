"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { MoreHorizontal, X } from "lucide-react";
import { DeleteNodeDialog } from "@/components/delete-node-dialog";
import { usePopoverDismiss } from "@/components/popover-dismiss";
import { texHtml } from "./inline-tex";
import type { GraphModel } from "./graph-model";

/** Inline TeX text (claim statements, names). */
export function Tex({ text, className }: { text: string; className?: string }) {
	const html = useMemo(() => texHtml(text), [text]);
	return <span className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}

const sectionLabel = "mt-5 mb-1.5 font-ui text-xs text-jlt-mute";

/** The right-hand claim panel: where the claim sits, what it follows
 *  from, what it leads to, where it came from, and what to do with it. */
export function ClaimPanel({
	model,
	id,
	onOpen,
	onClose,
	onDeleted,
	onPractice,
	onVideo,
}: {
	model: GraphModel;
	id: string;
	onOpen: (id: string) => void;
	onClose: () => void;
	onDeleted: (ids: string[], graphRevision: number) => void;
	onPractice: (claimIds: string[]) => void;
	/** Make a video on this claim. */
	onVideo?: (claimIds: string[]) => void;
}) {
	const claim = model.byId.get(id);
	const [menuOpen, setMenuOpen] = useState(false);
	const [confirm, setConfirm] = useState(false);
	const menuRef = useRef<HTMLDivElement>(null);
	const closeMenu = useCallback(() => setMenuOpen(false), []);
	usePopoverDismiss(menuRef, menuOpen, closeMenu);
	if (!claim) return null;

	const leaf = claim.group.join("\u0000");
	const row = (otherId: string) => {
		const other = model.byId.get(otherId);
		if (!other) return null;
		const foreign = other.group.join("\u0000") !== leaf;
		return (
			<button
				key={otherId}
				type="button"
				data-testid={`claim-row-${otherId}`}
				onClick={() => onOpen(otherId)}
				className="w-full rounded-sm border border-border px-2.5 py-2 text-left transition-colors hover:bg-jlt-hover"
			>
				<Tex text={other.statement} className="block font-prose text-[15px] leading-snug text-jlt-strong" />
				{foreign && <span className="mt-0.5 block font-ui text-[11.5px] text-jlt-faint">{other.group.at(-1)}</span>}
			</button>
		);
	};
	const follows = model.premisesOf.get(id) ?? [];
	const leads = [...new Set((model.conclusionsOf.get(id) ?? []).map((a) => a.conclusion))];
	const lessons = claim.sessions.filter((s) => model.sessions[s] !== undefined);
	const files = claim.files.map((f) => model.fileSources[f]).filter((f): f is string => !!f);

	return (
		<aside data-testid="claim-panel" aria-label="Claim" className="jlt-slide-in relative flex h-full w-[340px] shrink-0 flex-col overflow-y-auto border-l border-border px-5 pt-5 pb-8">
			<div className="flex items-start gap-2">
				<p data-testid="claim-path" className="min-w-0 flex-1 pt-0.5 font-ui text-xs text-jlt-mute">{claim.group.join(" / ")}</p>
				<div ref={menuRef} className="relative">
					<button type="button" aria-label="More" aria-expanded={menuOpen} onClick={() => setMenuOpen((v) => !v)}
						className="flex size-7 items-center justify-center rounded-sm text-jlt-mute transition-colors hover:bg-jlt-hover hover:text-foreground">
						<MoreHorizontal aria-hidden="true" className="size-4" />
					</button>
					{menuOpen && (
						<div role="menu" className="lh-pop absolute top-full right-0 z-10 mt-1 w-40 rounded-lg border bg-card p-1">
							<button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setConfirm(true); }}
								className="w-full rounded-sm px-2 py-1.5 text-left font-ui text-sm text-bad hover:bg-jlt-hover">Delete claim</button>
						</div>
					)}
				</div>
				<button type="button" aria-label="Close" onClick={onClose}
					className="flex size-7 items-center justify-center rounded-sm text-jlt-mute transition-colors hover:bg-jlt-hover hover:text-foreground">
					<X aria-hidden="true" className="size-4" />
				</button>
			</div>
			<Tex text={claim.statement} className="mt-2 block font-prose text-xl leading-7 text-foreground" />

			{follows.length > 0 && (
				<section data-testid="claim-follows">
					<p className={sectionLabel}>Follows from</p>
					<div className="flex flex-col gap-1.5">
						{follows.map((a) => a.premises.length > 1
							? <div key={a.id} data-testid="claim-joint" className="flex flex-col gap-1 border-l border-jlt-faint pl-2">{a.premises.map(row)}</div>
							: row(a.premises[0]!))}
					</div>
				</section>
			)}
			{leads.length > 0 && (
				<section data-testid="claim-leads">
					<p className={sectionLabel}>Leads to</p>
					<div className="flex flex-col gap-1.5">{leads.map(row)}</div>
				</section>
			)}
			{(lessons.length > 0 || files.length > 0) && (
				<section data-testid="claim-source">
					<p className={sectionLabel}>Source</p>
					<div className="flex flex-col gap-1 font-ui text-[13px] text-jlt-body">
						{lessons.map((s) => <Link key={s} href={`/chat/${s}`} className="truncate hover:text-foreground">{model.sessions[s]}</Link>)}
						{files.map((f) => <span key={f} className="truncate">{f}</span>)}
					</div>
				</section>
			)}
			<div className="mt-6 flex gap-2">
				<button type="button" onClick={() => onPractice([id])}
					className="rounded-sm bg-primary px-3 py-1.5 font-ui text-[13px] font-medium text-primary-foreground transition-[opacity,transform] hover:opacity-90 active:scale-[0.97]">Practice</button>
				{lessons.length > 0 && (
					<Link href={`/chat/${lessons.at(-1)}`}
						className="rounded-sm border border-border px-3 py-1.5 font-ui text-[13px] text-foreground transition-colors hover:bg-jlt-hover">Open lesson</Link>
				)}
				{onVideo && <button type="button" data-testid="claim-make-video" onClick={() => onVideo([id])}
					className="rounded-sm border border-border px-3 py-1.5 font-ui text-[13px] text-foreground transition-colors hover:bg-jlt-hover">Make a video</button>}
			</div>
			<DeleteNodeDialog
				nodes={confirm ? [{ id, name: claim.name }] : null}
				onClose={() => setConfirm(false)}
				onDeleted={(ids, revision) => { setConfirm(false); onDeleted(ids, revision); }}
			/>
		</aside>
	);
}
