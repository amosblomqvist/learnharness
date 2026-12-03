"use client";
/**
 * Fork-owned provider icons + colored letter account badges matching T3 Code's
 * model picker rail, model rows, and trigger pill.
 */
import { baseProviderOf, type AccountBadgeColor } from "@/src/core";

const BADGE_BG: Record<AccountBadgeColor, string> = {
	purple: "bg-purple-600 text-white",
	amber: "bg-amber-400 text-zinc-950",
	blue: "bg-blue-600 text-white",
	emerald: "bg-emerald-500 text-zinc-950",
	rose: "bg-rose-600 text-white",
	cyan: "bg-cyan-400 text-zinc-950",
	orange: "bg-orange-500 text-white",
	slate: "bg-slate-500 text-white",
};

export function badgeColorClass(color: string | undefined): string {
	if (color && color in BADGE_BG) return BADGE_BG[color as AccountBadgeColor];
	return BADGE_BG.purple;
}

function ProviderGlyph({ base, className }: { base: string; className: string }) {
	switch (base) {
		case "chatgpt":
		case "openai":
			return (
				<svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
					<path
						d="M21.4 10.2a5.5 5.5 0 0 0-.47-4.53 5.6 5.6 0 0 0-6.02-2.68A5.5 5.5 0 0 0 10.75 1a5.6 5.6 0 0 0-5.34 3.88 5.5 5.5 0 0 0-3.68 2.67 5.6 5.6 0 0 0 .69 6.56 5.5 5.5 0 0 0 .47 4.52 5.6 5.6 0 0 0 6.02 2.68A5.5 5.5 0 0 0 13.07 23a5.6 5.6 0 0 0 5.34-3.88 5.5 5.5 0 0 0 3.68-2.67 5.6 5.6 0 0 0-.69-6.25Z"
						stroke="currentColor"
						strokeWidth="1.65"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
					<path
						d="M9.3 8.2 14.7 11.3M9.3 15.8l5.4-3.1M12 6.6v6.2M12 11.2v6.2M7.3 11.3l5.4 3.1M16.7 12.7l-5.4-3.1"
						stroke="currentColor"
						strokeWidth="1.35"
						strokeLinecap="round"
					/>
				</svg>
			);
		case "claude-code":
		case "anthropic":
			return (
				<svg viewBox="0 0 24 24" fill="none" className={`${className} text-[#D97757]`} aria-hidden="true">
					<path
						d="M12 2.5v19M4.8 5.8l14.4 12.4M19.2 5.8 4.8 18.2M2.5 12h19M7.6 3.5l8.8 17M16.4 3.5l-8.8 17"
						stroke="currentColor"
						strokeWidth="2"
						strokeLinecap="round"
					/>
				</svg>
			);
		case "antigravity":
			return (
				<svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
					<defs>
						<linearGradient id="lh-ag-grad" x1="3" y1="20" x2="21" y2="4" gradientUnits="userSpaceOnUse">
							<stop offset="0%" stopColor="#38bdf8" />
							<stop offset="45%" stopColor="#818cf8" />
							<stop offset="75%" stopColor="#f59e0b" />
							<stop offset="100%" stopColor="#34d399" />
						</linearGradient>
					</defs>
					<path
						d="M4.5 18.8C7.2 12.5 9.8 5.2 12 4.2c2.2 1 4.8 8.3 7.5 14.6-2.4-2.1-4.8-3.8-7.5-3.8s-5.1 1.7-7.5 3.8Z"
						fill="url(#lh-ag-grad)"
					/>
				</svg>
			);
		case "google":
			return (
				<svg viewBox="0 0 24 24" fill="none" className={`${className} text-sky-400`} aria-hidden="true">
					<path
						d="M12 2.5c1.1 5.2 4.3 8.4 9.5 9.5-5.2 1.1-8.4 4.3-9.5 9.5-1.1-5.2-4.3-8.4-9.5-9.5 5.2-1.1 8.4-4.3 9.5-9.5Z"
						fill="currentColor"
					/>
				</svg>
			);
		case "openrouter":
			return (
				<svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
					<circle cx="5" cy="12" r="2.2" stroke="currentColor" strokeWidth="1.8" />
					<circle cx="19" cy="6" r="2.2" stroke="currentColor" strokeWidth="1.8" />
					<circle cx="19" cy="18" r="2.2" stroke="currentColor" strokeWidth="1.8" />
					<path d="M7.2 12h4.2c1.6 0 2.5-6 5.4-6M11.4 12c1.6 0 2.5 6 5.4 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
				</svg>
			);
		case "xai":
		case "xai-subscription":
			return (
				<svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
					<path d="M4.5 4.5 19.5 19.5M19.5 4.5 4.5 19.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
				</svg>
			);
		case "github-copilot-subscription":
			return (
				<svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
					<rect x="3.5" y="7" width="17" height="10" rx="5" stroke="currentColor" strokeWidth="1.8" />
					<circle cx="9.2" cy="12" r="1.4" fill="currentColor" />
					<circle cx="14.8" cy="12" r="1.4" fill="currentColor" />
				</svg>
			);
		case "custom":
			return (
				<svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
					<rect x="4" y="4.5" width="16" height="6" rx="1.8" stroke="currentColor" strokeWidth="1.7" />
					<rect x="4" y="13.5" width="16" height="6" rx="1.8" stroke="currentColor" strokeWidth="1.7" />
					<circle cx="8" cy="7.5" r="1" fill="currentColor" />
					<circle cx="8" cy="16.5" r="1" fill="currentColor" />
				</svg>
			);
		default: {
			const letter = (base.replace(/[^a-z0-9]/gi, "")[0] ?? "?").toUpperCase();
			return (
				<span
					aria-hidden="true"
					className={`${className} inline-flex items-center justify-center rounded-sm bg-muted font-ui text-[10px] font-semibold text-foreground`}
				>
					{letter}
				</span>
			);
		}
	}
}

export function ProviderIcon({
	provider,
	badge,
	badgeColor,
	size = "sm",
}: {
	provider: string;
	badge?: string;
	badgeColor?: string;
	size?: "sm" | "md";
}) {
	const base = baseProviderOf(provider) ?? provider;
	const glyphClass = size === "md" ? "size-[18px]" : "size-4";
	return (
		<span className="relative inline-flex shrink-0 items-center justify-center">
			<ProviderGlyph base={base} className={glyphClass} />
			{badge && (
				<span
					aria-hidden="true"
					data-testid={`account-badge-${provider}`}
					className={`pointer-events-none absolute -bottom-1 -right-1 flex size-[12px] items-center justify-center rounded-full text-[8px] font-bold leading-none ring-[1.5px] ring-card ${badgeColorClass(badgeColor)}`}
				>
					{badge}
				</span>
			)}
		</span>
	);
}
