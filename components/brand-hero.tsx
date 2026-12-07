/**
 * BrandHero — the empty-home welcome (college brand wave, 2026-11-28).
 * Replaces the empty knowledge-graph placeholder in a branded build (same
 * trigger: the graph has no nodes yet). Pure (props in, markup out) so the
 * render suite can pin it statically.
 *
 * Two layouts, chosen by the pack:
 *  - BANNER (no starters): logo, greeting, tagline, optional hero image and
 *    the first-action hint.
 *  - WORKSHOP (the pack lists starters, workshop wave 2026-12-07): the hero
 *    art (or the logo) on top, the optional badge, greeting, tagline and a
 *    grid of starter cards. A card click announces BRAND_STARTER_EVENT; the
 *    home composer listens, switches mode and drafts the prompt (never sends).
 */
import { BookOpenIcon, BrainIcon, CalendarCheckIcon, DumbbellIcon, FileTextIcon, GraduationCapIcon, LightbulbIcon, SparklesIcon, type LucideIcon } from "lucide-react";
import type { ActiveBrand, BrandStarter } from "@/src/core";
import { BrandLogo } from "@/components/brand-logo";

/** Window event a starter card dispatches; detail = BrandStarterDetail. */
export const BRAND_STARTER_EVENT = "study:brand-starter";
export type BrandStarterDetail = Pick<BrandStarter, "mode" | "prompt">;

const STARTER_ICONS: Record<BrandStarter["icon"], LucideIcon> = {
	"graduation-cap": GraduationCapIcon,
	dumbbell: DumbbellIcon,
	lightbulb: LightbulbIcon,
	"calendar-check": CalendarCheckIcon,
	"file-text": FileTextIcon,
	"book-open": BookOpenIcon,
	sparkles: SparklesIcon,
	brain: BrainIcon,
};

function announceStarter(starter: BrandStarter) {
	const detail: BrandStarterDetail = { mode: starter.mode, prompt: starter.prompt };
	window.dispatchEvent(new CustomEvent(BRAND_STARTER_EVENT, { detail }));
}

export function BrandHero({ brand }: { brand: ActiveBrand }) {
	if (brand.starters.length > 0) return <WorkshopHero brand={brand} />;
	return (
		<div data-testid="brand-hero" className="flex max-w-md flex-col items-center gap-3 text-center">
			<BrandLogo brand={brand} className="size-16" />
			{brand.badge ? <BrandBadge text={brand.badge} /> : null}
			<h1 className="font-title text-2xl text-foreground">{brand.greeting}</h1>
			<p className="text-base text-muted-foreground">{brand.tagline}</p>
			{brand.heroSrc ? (
				// A pack-supplied static image (public/brand/); decorative.
				// eslint-disable-next-line @next/next/no-img-element
				<img
					src={brand.heroSrc}
					alt=""
					aria-hidden="true"
					draggable={false}
					className="mt-1 h-40 w-full rounded-xl border border-border object-cover"
				/>
			) : null}
			<div className="mt-1 text-sm text-muted-foreground">
				<p>Start a session to begin learning.</p>
				<p className="mt-1 text-xs">Attach your material with the paperclip or drag and drop.</p>
			</div>
		</div>
	);
}

function BrandBadge({ text }: { text: string }) {
	return (
		<span data-testid="brand-badge" className="rounded-md border border-border bg-card px-2 py-0.5 text-xs font-medium text-foreground">
			{text}
		</span>
	);
}

function WorkshopHero({ brand }: { brand: ActiveBrand }) {
	const count = brand.starters.length;
	// Five cards read as 2 + 1 over 1 + 1 + 1: the first card spans two
	// columns whenever the last row would otherwise be short by one.
	const widenFirst = count % 3 === 2;
	return (
		<div data-testid="brand-hero" data-layout="workshop" className="flex w-full max-w-xl flex-col items-center gap-3 text-center">
			{brand.heroSrc ? (
				// The pack's hero art (a mascot); decorative.
				// eslint-disable-next-line @next/next/no-img-element
				<img data-testid="brand-hero-art" src={brand.heroSrc} alt="" aria-hidden="true" draggable={false} className="h-40 w-auto" />
			) : (
				<BrandLogo brand={brand} className="size-16" />
			)}
			{brand.badge ? <BrandBadge text={brand.badge} /> : null}
			<h1 className="font-title text-3xl text-foreground">{brand.greeting}</h1>
			<p className="max-w-md text-sm text-muted-foreground">{brand.tagline}</p>
			<div data-testid="brand-starters" className="mt-3 grid w-full grid-cols-1 gap-3 sm:grid-cols-3">
				{brand.starters.map((starter, i) => {
					const Icon = STARTER_ICONS[starter.icon];
					return (
						<button
							key={starter.command}
							type="button"
							data-testid="brand-starter"
							data-command={starter.command}
							data-color={starter.color}
							onClick={() => announceStarter(starter)}
							className={`flex min-h-16 items-start gap-2.5 rounded-xl border border-border bg-card px-3 py-2.5 text-left ${widenFirst && i === 0 ? "sm:col-span-2" : ""}`}
						>
							<span data-slot="starter-icon" className="flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-background">
								<Icon aria-hidden="true" className="size-5" />
							</span>
							<span className="flex min-w-0 flex-col gap-0.5">
								<span className="font-title text-base text-foreground">/{starter.command}</span>
								<span className="text-xs text-muted-foreground">{starter.description}</span>
							</span>
						</button>
					);
				})}
			</div>
		</div>
	);
}
