"use client";

import type { CompactionDetails } from "@/src/core";
import { useI18n } from "@/components/i18n";

export interface CompactionDividerData {
	content: string;
	details: CompactionDetails;
}

export function CompactionMomentDivider({ data: _data }: { data: CompactionDividerData }) {
	const { t } = useI18n();
	return (
		<div className="flex w-full items-center justify-center py-1">
			<span data-testid="compaction-divider" className="px-1.5 text-xs text-muted-foreground/70">
				{t("chat.compactionDivider")}
			</span>
		</div>
	);
}

export function CompactionCutDivider({ data }: { data: CompactionDividerData }) {
	const { t } = useI18n();
	const kTok = data.details.tokensBefore > 0 ? t("chat.compactionTokens", { value: Math.round(data.details.tokensBefore / 1000) }) : "";
	return (
		<div data-testid="compaction-cut-divider" className="my-4 flex w-full items-center gap-3">
			<span className="h-0 flex-1 border-t-2 border-dotted border-border/50" aria-hidden />
			<span className="rounded-full border border-border/80 px-2.5 py-0.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
				{t("chat.compactionCut")}{kTok}
			</span>
			<span className="h-0 flex-1 border-t-2 border-dotted border-border/50" aria-hidden />
		</div>
	);
}
