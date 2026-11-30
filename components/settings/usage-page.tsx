"use client";

import { useEffect, useState } from "react";
import type { ChatListItem, SessionPricing, TurnUsage } from "@/src/core";
import { summarizeUsage, type UsageSummary } from "@/components/usage-summary";
import { formatTokens, formatUsd } from "@/components/usage-format";

type GraphCosts = { totalDollars?: number | null };
type PracticeUsage = { at: string; cost: number | null; tokens: number };
const DAY = 86_400_000;

/** Quizzes and exams folded into the totals: one row, plus week/month. Pure, for tests. */
export function withPracticeUsage(summary: UsageSummary, practice: readonly PracticeUsage[], now: Date): { summary: UsageSummary; row: { tokens: number; cost: number | null } | null } {
	if (practice.length === 0) return { summary, row: null };
	let { week, month } = summary;
	let cost: number | null = null;
	let tokens = 0;
	for (const p of practice) {
		tokens += p.tokens;
		if (p.cost === null) continue;
		cost = (cost ?? 0) + p.cost;
		const age = now.getTime() - new Date(p.at).getTime();
		if (age <= 7 * DAY) week = (week ?? 0) + p.cost;
		if (age <= 30 * DAY) month = (month ?? 0) + p.cost;
	}
	return { summary: { ...summary, week, month }, row: { tokens, cost } };
}

/** Settings → Usage: estimated spend this week and month, and per session.
 *  Reads every session's stats once per visit (sequentially). */
export function UsagePage() {
	const [summary, setSummary] = useState<UsageSummary | null>(null);
	const [graph, setGraph] = useState<number | null>(null);
	const [practiceRow, setPracticeRow] = useState<{ tokens: number; cost: number | null } | null>(null);
	const [videoRow, setVideoRow] = useState<{ tokens: number; cost: number | null } | null>(null);
	useEffect(() => {
		let live = true;
		void (async () => {
			try {
				const { chats } = (await (await fetch("/api/chats", { cache: "no-store" })).json()) as { chats: ChatListItem[] };
				const rows = [];
				for (const c of chats) {
					try {
						const stats = (await (await fetch(`/api/chats/${c.id}?view=stats`, { cache: "no-store" })).json()) as { turns?: TurnUsage[]; pricing?: SessionPricing };
						rows.push({ chatId: c.id, title: c.title, turns: stats.turns ?? [], pricing: stats.pricing });
					} catch { /* one unreadable session does not hide the rest */ }
					if (!live) return;
				}
				let base = summarizeUsage(rows, new Date());
				try {
					const { usage } = (await (await fetch("/api/practice?usage=1", { cache: "no-store" })).json()) as { usage?: PracticeUsage[] };
					const folded = withPracticeUsage(base, usage ?? [], new Date());
					base = folded.summary;
					if (live) setPracticeRow(folded.row);
				} catch { /* practice costs are optional */ }
				try {
					const { usage } = (await (await fetch("/api/videos?usage=1", { cache: "no-store" })).json()) as { usage?: PracticeUsage[] };
					const folded = withPracticeUsage(base, usage ?? [], new Date());
					base = folded.summary;
					if (live) setVideoRow(folded.row);
				} catch { /* video costs are optional */ }
				if (live) setSummary(base);
			} catch {
				if (live) setSummary({ week: null, month: null, sessions: [] });
			}
			try {
				const costs = (await (await fetch("/api/graph/costs", { cache: "no-store" })).json()) as GraphCosts;
				if (live) setGraph(typeof costs.totalDollars === "number" ? costs.totalDollars : null);
			} catch { /* graph costs are optional */ }
		})();
		return () => { live = false; };
	}, []);
	const money = (n: number | null) => (n === null ? "—" : formatUsd(n));
	return (
		<div data-testid="usage-page">
			<p className="mb-5 text-[13px] text-jlt-mute">Estimated from API prices. Subscriptions and local models are not counted.</p>
			<div className="mb-6 flex gap-10">
				<div>
					<div className="text-xs text-jlt-mute">This week</div>
					<div className="font-mono text-[26px] text-foreground" data-testid="usage-week">{summary ? money(summary.week) : "—"}</div>
				</div>
				<div>
					<div className="text-xs text-jlt-mute">This month</div>
					<div className="font-mono text-[26px] text-foreground" data-testid="usage-month">{summary ? money(summary.month) : "—"}</div>
				</div>
			</div>
			<table className="w-full border-collapse text-[13px]">
				<thead>
					<tr>
						<th className="border-b border-border py-2 text-left text-xs font-normal text-jlt-faint">Session</th>
						<th className="border-b border-border py-2 text-right text-xs font-normal text-jlt-faint">Tokens</th>
						<th className="border-b border-border py-2 text-right text-xs font-normal text-jlt-faint">Cost</th>
					</tr>
				</thead>
				<tbody>
					{(summary?.sessions ?? []).map((s) => (
						<tr key={s.chatId}>
							<td className="max-w-0 truncate border-b border-border py-2.5 pr-4 text-jlt-strong">{s.title}</td>
							<td className="border-b border-border py-2.5 text-right font-mono text-xs text-jlt-body">{formatTokens(s.tokens)}</td>
							<td className="border-b border-border py-2.5 text-right font-mono text-xs text-jlt-body">{money(s.cost)}</td>
						</tr>
					))}
					{practiceRow && (
						<tr>
							<td className="border-b border-border py-2.5 pr-4 text-jlt-strong">Quizzes and exams</td>
							<td className="border-b border-border py-2.5 text-right font-mono text-xs text-jlt-body">{formatTokens(practiceRow.tokens)}</td>
							<td className="border-b border-border py-2.5 text-right font-mono text-xs text-jlt-body">{money(practiceRow.cost)}</td>
						</tr>
					)}
					{videoRow && (
						<tr>
							<td className="border-b border-border py-2.5 pr-4 text-jlt-strong">Videos</td>
							<td className="border-b border-border py-2.5 text-right font-mono text-xs text-jlt-body">{formatTokens(videoRow.tokens)}</td>
							<td className="border-b border-border py-2.5 text-right font-mono text-xs text-jlt-body">{money(videoRow.cost)}</td>
						</tr>
					)}
					{graph !== null && (
						<tr>
							<td className="border-b border-border py-2.5 pr-4 text-jlt-strong">Graph building</td>
							<td className="border-b border-border py-2.5 text-right font-mono text-xs text-jlt-faint" />
							<td className="border-b border-border py-2.5 text-right font-mono text-xs text-jlt-body">{money(graph)}</td>
						</tr>
					)}
				</tbody>
			</table>
		</div>
	);
}
