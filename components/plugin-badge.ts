import type { PluginBadgeProps } from "@/src/core";
import { clientTranslate } from "@/components/i18n";

export function validateBadge({ text, color }: PluginBadgeProps) {
	if (typeof text !== "string") throw new TypeError(clientTranslate("pluginChromeMeta.badgeTextMustBeString"));
	if (color !== undefined && (typeof color !== "string" || !color.trim() ||
		!globalThis.CSS?.supports("color", color) ||
		!globalThis.CSS.supports("background-color", `color-mix(in oklab, ${color} 15%, transparent)`))) {
		throw new TypeError(clientTranslate("pluginChromeMeta.badgeColorInvalid"));
	}
}

/** Formatter input is already owned and frozen by the saved renderer mount.
 * Copy only validated badge fields so later plugin mutations cannot affect paint. */
export function readOutcomeBadge<T>(format: ((outcome: Readonly<T>) => PluginBadgeProps | undefined) | undefined, outcome: T | undefined, report?: (error: unknown) => void): PluginBadgeProps | undefined {
	if (!format || outcome === undefined) return;
	try {
		const descriptor = format(outcome);
		if (descriptor === undefined) return;
		if (descriptor && typeof (descriptor as Partial<PromiseLike<unknown>>).then === "function") {
			// JavaScript plugins can violate the synchronous contract with a rejected promise.
			void Promise.resolve(descriptor).catch(() => {});
			throw new TypeError(clientTranslate("pluginChromeMeta.badgeFormatterAsync"));
		}
		if (!descriptor || typeof descriptor !== "object" || Array.isArray(descriptor)) throw new TypeError(clientTranslate("pluginChromeMeta.badgeFormatterShape"));
		const { text, color } = descriptor;
		const badge = { text, color };
		validateBadge(badge);
		return badge;
	} catch (error) {
		try { report?.(error); } catch { /* Reporting cannot prevent the legacy render. */ }
	}
}
