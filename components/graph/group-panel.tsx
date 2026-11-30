"use client";

import Link from "next/link";
import { groupLinks, type GraphModel, type GroupNode } from "./graph-model";
import { Tex } from "./claim-panel";


/** The left panel: every group with its claim count, or one group's
 *  claims, what it builds on and what uses it, and its lessons. Plan 4
 *  turns groups into Wikipedia fields; this panel does not change. */
export function GroupPanel({
	model,
	group,
	title = "Fields",
	onSelectGroup,
	onOpenClaim,
	onPractice,
	onQuiz,
	onVideo,
	branches,
}: {
	model: GraphModel;
	group: GroupNode | null;
	onSelectGroup: (path: string[] | null) => void;
	onOpenClaim: (id: string) => void;
	onPractice: (ids: string[]) => void;
	/** Generate a default quiz on these claims at once. */
	onQuiz: (ids: string[]) => void;
	/** Make a video on these claims. */
	onVideo?: (ids: string[]) => void;
	/** What the groups are called ("Fields" once claims carry fields). */
	title?: string;
	/** Headings over the top-level groups, in order (Wikipedia's branches). */
	branches?: { name: string; disciplines: ReadonlySet<string> }[];
}) {
	return (
		<aside data-testid="group-panel" aria-label={title} className="jlt-slide-in-left flex h-full w-[280px] shrink-0 flex-col overflow-y-auto border-r border-border px-2.5 pt-3.5 pb-6">
			{group ? <GroupView model={model} group={group} title={title} onSelectGroup={onSelectGroup} onOpenClaim={onOpenClaim} onPractice={onPractice} onQuiz={onQuiz} onVideo={onVideo} /> : <GroupTree model={model} title={title} branches={branches} onSelectGroup={onSelectGroup} />}
		</aside>
	);
}

function Count({ n }: { n: number }) {
	return <span className="font-mono text-[11px] leading-5 text-jlt-faint">{n}</span>;
}

function GroupTree({ model, title, branches, onSelectGroup }: {
	model: GraphModel;
	title: string;
	branches?: { name: string; disciplines: ReadonlySet<string> }[];
	onSelectGroup: (path: string[]) => void;
}) {
	const top = model.groups.filter((g) => g.depth === 1);
	const childrenOf = (g: GroupNode) => model.groups.filter((c) => c.depth === g.depth + 1 && c.path.slice(0, g.depth).join("\u0000") === g.key);
	const rows = (groups: GroupNode[]) => groups.map((g) => (
		<div key={g.key}>
			<button type="button" data-testid={`group-row-${g.name}`} onClick={() => onSelectGroup(g.path)}
				className="flex w-full items-center justify-between gap-2.5 rounded-sm px-2 py-1.5 text-left font-ui text-[13px] text-foreground transition-colors hover:bg-jlt-hover">
				<span className="min-w-0 truncate">{g.name}</span><Count n={g.members.length} />
			</button>
			{childrenOf(g).map((c) => (
				<button key={c.key} type="button" onClick={() => onSelectGroup(c.path)}
					className="flex w-full items-center justify-between gap-2.5 rounded-sm py-1.5 pr-2 pl-5 text-left font-ui text-[13px] text-jlt-strong transition-colors hover:bg-jlt-hover">
					<span className="min-w-0 truncate">{c.name}</span><Count n={c.members.length} />
				</button>
			))}
		</div>
	));
	const placed = new Set<string>();
	const sections = (branches ?? []).map((b) => {
		const groups = top.filter((g) => b.disciplines.has(g.name) && !placed.has(g.key));
		for (const g of groups) placed.add(g.key);
		return { name: b.name, groups };
	}).filter((s) => s.groups.length > 0);
	const rest = top.filter((g) => !placed.has(g.key));
	return (
		<>
			<p className="px-2 pb-2.5 font-ui text-[13px] font-medium text-foreground">{title}</p>
			{sections.map((s) => (
				<section key={s.name} data-testid={`branch-${s.name}`}>
					<p className="px-2 pt-2.5 pb-1 font-ui text-xs text-jlt-faint">{s.name}</p>
					{rows(s.groups)}
				</section>
			))}
			{rest.length > 0 && sections.length > 0 && <div className="pt-2.5" />}
			{rows(rest)}
		</>
	);
}

function GroupView({ model, group, title, onSelectGroup, onOpenClaim, onPractice, onQuiz, onVideo }: {
	model: GraphModel;
	title: string;
	group: GroupNode;
	onSelectGroup: (path: string[] | null) => void;
	onOpenClaim: (id: string) => void;
	onPractice: (ids: string[]) => void;
	/** Generate a default quiz on these claims at once. */
	onQuiz: (ids: string[]) => void;
	/** Make a video on these claims. */
	onVideo?: (ids: string[]) => void;
}) {
	const claims = group.members.map((id) => model.byId.get(id)!).filter(Boolean);
	const lessons = [...new Set(claims.flatMap((c) => c.sessions))].filter((s) => model.sessions[s] !== undefined);
	const { buildsOn, usedBy } = groupLinks(model, group);
	const section = "px-2 pt-5 pb-1.5 font-ui text-xs text-jlt-mute";
	const linkRow = ([g, n]: [GroupNode, number]) => (
		<button key={g.key} type="button" onClick={() => onSelectGroup(g.path)}
			className="flex w-full items-center justify-between gap-2.5 rounded-sm px-2 py-1.5 text-left font-ui text-[13px] text-jlt-strong transition-colors hover:bg-jlt-hover">
			<span className="min-w-0 truncate">{g.name}{g.depth > 1 && <span className="text-xs text-jlt-faint">{` ${g.path[0]}`}</span>}</span><Count n={n} />
		</button>
	);
	return (
		<>
			<button type="button" onClick={() => onSelectGroup(null)} className="self-start px-2 pb-3 font-ui text-xs text-jlt-mute transition-colors hover:text-foreground">{`← All ${title.toLowerCase()}`}</button>
			{group.depth > 1 && <p className="px-2 font-ui text-xs text-jlt-mute">{group.path.slice(0, -1).join(" / ")}</p>}
			<h2 data-testid="group-title" className="px-2 pt-0.5 font-ui text-[22px] leading-[30px] font-normal tracking-[-0.4px] text-foreground">{group.name}</h2>
			<p className="px-2 font-ui text-xs text-jlt-faint">
				{`${claims.length} ${claims.length === 1 ? "claim" : "claims"}`}{lessons.length > 0 && ` from ${lessons.length} ${lessons.length === 1 ? "lesson" : "lessons"}`}
			</p>
			<div className="flex gap-2 px-2 pt-3.5">
				<button type="button" onClick={() => onPractice(group.members)}
					className="rounded-sm bg-primary px-3 py-1.5 font-ui text-[13px] font-medium text-primary-foreground transition-[opacity,transform] hover:opacity-90 active:scale-[0.97]">Practice</button>
				<button type="button" data-testid="group-make-quiz" onClick={() => onQuiz(group.members)}
					className="rounded-sm border border-border px-3 py-1.5 font-ui text-[13px] text-foreground transition-colors hover:bg-jlt-hover">Make a quiz</button>
				{onVideo && <button type="button" data-testid="group-make-video" onClick={() => onVideo(group.members)}
					className="rounded-sm border border-border px-3 py-1.5 font-ui text-[13px] text-foreground transition-colors hover:bg-jlt-hover">Make a video</button>}
			</div>
			<p className={section}>Claims</p>
			<div className="flex flex-col gap-1.5 px-0.5">
				{claims.map((c) => (
					<button key={c.id} type="button" onClick={() => onOpenClaim(c.id)}
						className="rounded-sm border border-border px-2.5 py-2 text-left transition-colors hover:bg-jlt-hover">
						<Tex text={c.statement} className="block font-prose text-[14.5px] leading-snug text-jlt-strong" />
					</button>
				))}
			</div>
			{buildsOn.length > 0 && <><p className={section}>Builds on</p>{buildsOn.map(linkRow)}</>}
			{usedBy.length > 0 && <><p className={section}>Used by</p>{usedBy.map(linkRow)}</>}
			{lessons.length > 0 && (
				<>
					<p className={section}>Lessons</p>
					{lessons.map((s) => (
						<Link key={s} href={`/chat/${s}`} className="block truncate rounded-sm px-2 py-1.5 font-ui text-[13px] text-jlt-strong transition-colors hover:bg-jlt-hover">{model.sessions[s]}</Link>
					))}
				</>
			)}
		</>
	);
}
