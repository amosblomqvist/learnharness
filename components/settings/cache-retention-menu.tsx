"use client";

import type { CacheRetention } from "@earendil-works/pi-ai";
import { useI18n, tr } from "@/components/i18n";

const OPTIONS = [
	{ value: undefined, get compact() { return tr("cache.compactDefault"); }, get label() { return tr("cache.piDefault"); }, get description() { return tr("cache.piDefaultDesc"); } },
	{ value: "none", get compact() { return tr("cache.compactNone"); }, get label() { return tr("cache.noCaching"); }, get description() { return tr("cache.noneDesc"); } },
	{ value: "short", get compact() { return tr("cache.compactShort"); }, get label() { return tr("cache.shortRetention"); }, get description() { return tr("cache.shortDesc"); } },
	{ value: "long", get compact() { return tr("cache.compactLong"); }, get label() { return tr("cache.longRetention"); }, get description() { return tr("cache.longDesc"); } },
] as const;

export function cacheRetentionLabel(value: CacheRetention | undefined): string {
	return tr("cache.label", { compact: OPTIONS.find((option) => option.value === value)!.compact });
}

export function CacheRetentionMenu({ value, onPick }: {
	value: CacheRetention | undefined;
	onPick: (value: CacheRetention | undefined) => void;
}) {
	const { t } = useI18n();
	return <>
		<div className="border-b border-border px-2 pb-2">
			<p className="text-card-foreground">{t("settings.agent.cacheRetention")}</p>
			<p className="mt-1 text-muted-foreground">{t("cache.hint")}</p>
		</div>
		{OPTIONS.map((option) => <button
			key={option.value ?? "default"}
			type="button"
			data-testid={`cache-retention-option-${option.value ?? "default"}`}
			aria-pressed={value === option.value}
			onClick={() => onPick(option.value)}
			className={`rounded-lg px-2 py-2 text-left transition-colors hover:bg-muted ${value === option.value ? "bg-muted/60" : ""}`}
		>
			<span className="flex justify-between gap-2 text-card-foreground"><span>{option.label}</span>{value === option.value && <span aria-hidden>✓</span>}</span>
			<span className="mt-1 block text-muted-foreground">{option.description}</span>
		</button>)}
	</>;
}
