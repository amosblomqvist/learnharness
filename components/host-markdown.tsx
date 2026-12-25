"use client";

import { useEffect, useRef, useState, type ComponentProps } from "react";
import type { ExtraProps } from "streamdown";
import { ToolContentResponse, streamdownPlugins } from "@/components/ai-elements/message";
import { uncachedMarkdownCode } from "@/components/code-highlighting";
import { MarkdownDisplayOnlyContext, mdComponents } from "@/components/md-blocks";
import { cn } from "@/lib/utils";
import { useI18n } from "@/components/i18n-provider";

/** Streamdown's default image adds a download button independently of its
 * controls setting. Keep its image styling and passive error fallback here,
 * without changing the image component used by ordinary transcripts. */
function StaticMarkdownImage({ className, src, alt, node, onLoad, onError, ...props }: ComponentProps<"img"> & ExtraProps) {
	const { t } = useI18n();
	const image = useRef<HTMLImageElement>(null);
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		if (image.current?.complete) setFailed(image.current.naturalWidth === 0);
	}, []);
	const fallback = failed && props.width == null && props.height == null;
	if (!src) return null;
	return (
		<div className="group relative my-4 inline-block" data-streamdown="image-wrapper">
			{/* The Markdown pipeline owns URL sanitization, just as in chat. */}
			{/* eslint-disable-next-line @next/next/no-img-element */}
			<img
				alt={alt}
				className={cn("max-w-full rounded-lg", fallback && "hidden", className)}
				data-streamdown="image"
				onError={event => { setFailed(true); onError?.(event); }}
				onLoad={event => { setFailed(false); onLoad?.(event); }}
				ref={image}
				src={src}
				{...props}
			/>
			{fallback && <span className="text-muted-foreground text-xs italic" data-streamdown="image-fallback">{t("common.imageNotAvailable")}</span>}
			<div className="pointer-events-none absolute inset-0 hidden rounded-lg bg-black/10 group-hover:block" />
		</div>
	);
}

// Resolve lazily: the existing message/plugin-host module graph is cyclic.
// Once initialized, the module-scoped identity stays stable across snapshots.
let components: typeof mdComponents & { img: typeof StaticMarkdownImage };
function getComponents() {
	return components ??= { ...mdComponents, img: StaticMarkdownImage };
}
// A selectable option is already a button. Its Markdown may show links,
// but must never create a second interactive target inside that button.
let passiveComponents: ReturnType<typeof getComponents> & { a: typeof PassiveMarkdownLink };
function PassiveMarkdownLink({ children, className }: ComponentProps<"a"> & ExtraProps) {
	return <span className={cn("text-primary underline underline-offset-4", className)}>{children}</span>;
}
function getPassiveComponents() {
	return passiveComponents ??= { ...getComponents(), a: PassiveMarkdownLink };
}
const linkSafety = { enabled: false };
let plugins: typeof streamdownPlugins;
function getPlugins() {
	// Plugin-fed fences must not read or populate the native adapter's cache.
	return plugins ??= { ...streamdownPlugins, code: uncachedMarkdownCode };
}

/** Complete, display-only Markdown snapshots through the actual host message
 * pipeline, including its presentation-only tool-math recovery. The local
 * profile never changes transcript controls or plugin renderers. A new snapshot
 * retires the old async code/diagram subtree. */
export function HostMarkdown({ text, passiveLinks = false }: { text: string; passiveLinks?: boolean }) {
	return (
		<MarkdownDisplayOnlyContext.Provider value={true}>
			<ToolContentResponse key={text} mode="static" isAnimating={false} controls={false} components={passiveLinks ? getPassiveComponents() : getComponents()} plugins={getPlugins()} linkSafety={linkSafety}>
				{text}
			</ToolContentResponse>
		</MarkdownDisplayOnlyContext.Provider>
	);
}
