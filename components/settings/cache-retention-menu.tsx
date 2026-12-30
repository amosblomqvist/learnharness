"use client";

import type { CacheRetention } from "@earendil-works/pi-ai";
import { translateEn, useT, type Translate } from "@/components/i18n";

/** EN mirror of every catalog key this file renders — byte-identical to
 *  messages/en.json (drift-guard pinned). */
export const CACHE_RETENTION_EN: Record<string, string> = {
	"settings.agent.cacheRetention.heading": "Cache retention",
	"settings.agent.cacheRetention.description": "Controls the cache-retention preference sent to Pi. Support and duration depend on the provider and model. This does not guarantee a cache hit.",
	"settings.agent.cacheRetention.trigger.default": "Cache: default",
	"settings.agent.cacheRetention.trigger.none": "Cache: not requested",
	"settings.agent.cacheRetention.trigger.short": "Cache: short",
	"settings.agent.cacheRetention.trigger.long": "Cache: long",
	"settings.agent.cacheRetention.option.default.label": "Pi default",
	"settings.agent.cacheRetention.option.default.description": "Leave the option unset. Pi\u2019s normal behavior and environment override apply.",
	"settings.agent.cacheRetention.option.none.label": "Don\u2019t request caching",
	"settings.agent.cacheRetention.option.none.description": "Pass Pi\u2019s native none preference. Providers may still cache automatically.",
	"settings.agent.cacheRetention.option.short.label": "Short retention",
	"settings.agent.cacheRetention.option.short.description": "Pass Pi\u2019s native short preference. The duration depends on the provider and model.",
	"settings.agent.cacheRetention.option.long.label": "Long retention",
	"settings.agent.cacheRetention.option.long.description": "Pass Pi\u2019s native long preference. Cache-write costs may be higher.",
};

/** The four options, keyed by their catalog key. The `value` is the stored
 *  preference (undefined = Pi default); `key` selects the catalog strings. */
const OPTIONS = [
	{ value: undefined, key: "default" },
	{ value: "none", key: "none" },
	{ value: "short", key: "short" },
	{ value: "long", key: "long" },
] as const;

/** The collapsed trigger text ("Cache: default", etc.). Pure — exported for
 *  tests (i18n wave: the translate param defaults to translateEn, so the
 *  default path stays byte-identical). */
export function cacheRetentionLabel(value: CacheRetention | undefined, translate: Translate = translateEn): string {
	const key = OPTIONS.find((option) => option.value === value)!.key;
	return translate(`settings.agent.cacheRetention.trigger.${key}`);
}

export function CacheRetentionMenu({ value, onPick }: {
	value: CacheRetention | undefined;
	onPick: (value: CacheRetention | undefined) => void;
}) {
	const t = useT();
	return <>
		<div className="border-b border-border px-2 pb-2">
			<p className="text-card-foreground">{t("settings.agent.cacheRetention.heading")}</p>
			<p className="mt-1 text-muted-foreground">{t("settings.agent.cacheRetention.description")}</p>
		</div>
		{OPTIONS.map((option) => <button
			key={option.key}
			type="button"
			data-testid={`cache-retention-option-${option.key}`}
			aria-pressed={value === option.value}
			onClick={() => onPick(option.value)}
			className={`rounded-lg px-2 py-2 text-left transition-colors hover:bg-muted ${value === option.value ? "bg-muted/60" : ""}`}
		>
			<span className="flex justify-between gap-2 text-card-foreground"><span>{t(`settings.agent.cacheRetention.option.${option.key}.label`)}</span>{value === option.value && <span aria-hidden>✓</span>}</span>
			<span className="mt-1 block text-muted-foreground">{t(`settings.agent.cacheRetention.option.${option.key}.description`)}</span>
		</button>)}
	</>;
}
