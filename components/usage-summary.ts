import type { SessionPricing, TurnUsage } from "@/src/core";

export type UsageRow = { chatId: string; title: string; turns: TurnUsage[]; pricing?: SessionPricing };
export type UsageSummary = {
	/** Priced spend in the last 7 / 30 days; null when nothing in the window is priced. */
	week: number | null;
	month: number | null;
	sessions: { chatId: string; title: string; tokens: number; cost: number | null }[];
};

const DAY = 86_400_000;

function turnTokens(turn: TurnUsage): number {
	let n = 0;
	for (const step of turn.steps) n += (step.inputTokens ?? 0) + (step.outputTokens ?? 0) + (step.cacheReadTokens ?? 0) + (step.cacheWriteTokens ?? 0);
	return n;
}

/** Week/month totals by each turn's own time, plus a per-session table.
 *  Unpriced spend is never shown as $0: it stays null ("—"). */
export function summarizeUsage(rows: readonly UsageRow[], now: Date): UsageSummary {
	let week: number | null = null;
	let month: number | null = null;
	const sessions = rows.map((row) => {
		let tokens = 0;
		let cost: number | null = null;
		for (const turn of row.turns) {
			tokens += turnTokens(turn);
			const c = row.pricing?.turnCosts[turn.id];
			if (c === null || c === undefined) continue;
			cost = (cost ?? 0) + c;
			const age = now.getTime() - new Date(turn.at).getTime();
			if (age <= 7 * DAY) week = (week ?? 0) + c;
			if (age <= 30 * DAY) month = (month ?? 0) + c;
		}
		return { chatId: row.chatId, title: row.title, tokens, cost };
	});
	sessions.sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1) || b.tokens - a.tokens);
	return { week, month, sessions };
}
