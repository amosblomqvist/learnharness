/**
 * BrandHero — the empty-home welcome (college brand wave, 2026-11-28).
 * Replaces the empty knowledge-graph placeholder in a branded build (same
 * trigger: the graph has no nodes yet): the pack's logo, greeting, tagline,
 * optional hero image, and the existing first-action hint. Pure (props in,
 * markup out) so the render suite can pin it statically.
 */
import type { ActiveBrand } from "@/src/core";
import { BrandLogo } from "@/components/brand-logo";

export function BrandHero({ brand }: { brand: ActiveBrand }) {
	return (
		<div data-testid="brand-hero" className="flex max-w-md flex-col items-center gap-3 text-center">
			<BrandLogo brand={brand} className="size-16" />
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
