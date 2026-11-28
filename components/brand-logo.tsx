/**
 * BrandLogo — the build's mark (college brand wave, 2026-11-28): the brand
 * pack's logo.svg (served from public/brand/ by the build step), or the
 * original LH mark when branding is off (STUDY_BRAND=none). Sidebar home
 * link and the empty-home hero.
 */
import { ACTIVE_BRAND, PRODUCT_NAME, type ActiveBrand } from "@/src/core";
import { LhMark } from "@/components/lh-mark";

export function BrandLogo({ className = "", brand = ACTIVE_BRAND }: { className?: string; brand?: ActiveBrand | null }) {
	if (!brand) return <LhMark className={className} />;
	return (
		// A static SVG from the pack; next/image adds nothing for a vector.
		// eslint-disable-next-line @next/next/no-img-element
		<img src={brand.logoSrc} alt={brand.college ?? PRODUCT_NAME} className={className} draggable={false} />
	);
}
