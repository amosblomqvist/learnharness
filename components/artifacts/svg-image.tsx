import { svgImageSource } from "../../lib/svg-image-source";

// Preserve the component module's existing public export.
export { svgImageSource };

// An <img> keeps generated SVG outside the app's CSS and ID scope. Not a sanitizer.
export function SvgImage({
	svg,
	className,
	width,
}: {
	svg: string;
	className?: string;
	width?: number;
}) {
	// eslint-disable-next-line @next/next/no-img-element
	return <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgImageSource(svg))}`} alt="Figure" className={className} width={width} draggable={false} />;
}
