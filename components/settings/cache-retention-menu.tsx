"use client";

import type { CacheRetention } from "@earendil-works/pi-ai";
import { useI18n } from "@/components/i18n-provider";

const OPTIONS = [
	{ value: undefined, compactKey: "settings.cache.default.compact", labelKey: "settings.cache.default.label", descKey: "settings.cache.default.desc", compact: "default" },
	{ value: "none", compactKey: "settings.cache.none.compact", labelKey: "settings.cache.none.label", descKey: "settings.cache.none.desc", compact: "not requested" },
	{ value: "short", compactKey: "settings.cache.short.compact", labelKey: "settings.cache.short.label", descKey: "settings.cache.short.desc", compact: "short" },
	{ value: "long", compactKey: "settings.cache.long.compact", labelKey: "settings.cache.long.label", descKey: "settings.cache.long.desc", compact: "long" },
] as const;

export function cacheRetentionLabel(value: CacheRetention | undefined, t?: ReturnType<typeof useI18n>["t"]): string {
	const option = OPTIONS.find((o) => o.value === value)!;
	return t ? t("settings.cache.prefix", { value: t(option.compactKey) }) : `Cache: ${option.compact}`;
}

export function CacheRetentionMenu({ value, onPick }: {
	value: CacheRetention | undefined;
	onPick: (value: CacheRetention | undefined) => void;
}) {
	const { t } = useI18n();
	return <>
		<div className="border-b border-border px-2 pb-2">
			<p className="text-card-foreground">{t("settings.cache.title")}</p>
			<p className="mt-1 text-muted-foreground">{t("settings.cache.description")}</p>
		</div>
		{OPTIONS.map((option) => <button
			key={option.value ?? "default"}
			type="button"
			data-testid={`cache-retention-option-${option.value ?? "default"}`}
			aria-pressed={value === option.value}
			onClick={() => onPick(option.value)}
			className={`rounded-lg px-2 py-2 text-left transition-colors hover:bg-muted ${value === option.value ? "bg-muted/60" : ""}`}
		>
			<span className="flex justify-between gap-2 text-card-foreground"><span>{t(option.labelKey)}</span>{value === option.value && <span aria-hidden>✓</span>}</span>
			<span className="mt-1 block text-muted-foreground">{t(option.descKey)}</span>
		</button>)}
	</>;
}
