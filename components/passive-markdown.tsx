"use client";

import { useState } from "react";
import { defaultRehypePlugins, type Components, type StreamdownProps } from "streamdown";
import { COMMUNITY_README_IMAGE_COUNT } from "@/src/core";
import { MessageResponse, streamdownPlugins } from "@/components/ai-elements/message";
import { MarkdownCode, MarkdownDisplayOnlyContext, mdComponents } from "@/components/md-blocks";

const plainMarkdown = ["a", "blockquote", "br", "code", "del", "em", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "li", "ol", "p", "pre", "strong", "table", "tbody", "td", "th", "thead", "tr", "ul"];
const readmeElements = [...plainMarkdown, "b", "details", "div", "i", "img", "kbd", "picture", "s", "small", "span", "sub", "summary", "sup"];
// A README is a document, not a web page. Start from Streamdown's existing
// sanitizer plugin but use a narrower, explicit schema: no custom classes,
// styles, ids, events, frames, form controls, or srcset. A picture keeps its
// ordinary fallback img; a source element cannot initiate a network request.
const [sanitize] = defaultRehypePlugins.sanitize as [unknown, Record<string, unknown>];
const align = ["align", "left", "center", "right"];
const readmeRehypePlugins = [defaultRehypePlugins.raw, [sanitize, {
	tagNames: readmeElements,
	attributes: {
		a: ["href", "title"], img: ["src", "alt", "width", "title"],
		code: [["className", /^language-[\w+-]+$/]], details: ["open"],
		p: [align], div: [align], h1: [align], h2: [align], h3: [align], h4: [align], h5: [align], h6: [align],
		table: [align], td: [align], th: [align], ol: ["start"],
	},
	protocols: { href: ["https"], src: ["https"] },
	strip: ["script", "style", "iframe", "object", "embed", "svg", "math", "form", "template"],
}]] as NonNullable<StreamdownProps["rehypePlugins"]>;
let markdownComponents: Components;
let readmeComponents: Components;
function getMarkdownComponents() {
	// Resolve lazily, like HostMarkdown, because the shared renderer imports host UI.
	return markdownComponents ??= {
		...mdComponents,
		a: ({ href, children }) => href ? <a href={href} target="_blank" rel="noopener noreferrer" className="underline">{children}</a> : <>{children}</>,
		code: props => <MarkdownCode {...props} passive />,
	};
}
function getReadmeComponents() {
	return readmeComponents ??= {
		...getMarkdownComponents(),
		// Streamdown normally unwraps a paragraph containing only an image;
		// retain the sanitized paragraph so GitHub's align=center works.
		p: ({ children, node, ...rest }) => <p {...rest}>{children}</p>,
		img: ({ src, alt, width, title }) => <ReadmeImage key={typeof src === "string" ? src : undefined} src={typeof src === "string" ? src : undefined} alt={alt} width={Number(width)} title={title} />,
	};
}
function ReadmeImage({ src, alt = "", width, title }: { src?: string; alt?: string; width: number; title?: string }) {
	const [failed, setFailed] = useState(false);
	// urlTransform supplies only an approved same-origin image URL.
	if (failed || !src || !/^\/api\/plugin-catalog\/[a-z0-9-]+\/image\?/.test(src)) return alt ? <span className="text-muted-foreground">{alt}</span> : null;
	// eslint-disable-next-line @next/next/no-img-element -- bounded host endpoint, not a remote image optimizer
	return <img src={src} alt={alt} title={title} width={Number.isInteger(width) && width > 0 && width <= 4096 ? width : undefined} loading="lazy" decoding="async" className="inline-block max-w-full h-auto" onError={() => setFailed(true)} />;
}
function resolveLink(value: string, baseHref?: string): string | undefined {
	if (!value.startsWith("https://") && (!baseHref || value.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(value) || /\\/.test(value))) return;
	try {
		const url = new URL(value, baseHref);
		if (url.protocol === "https:" && !url.username && !url.password) return url.href;
	} catch { /* Non-HTTPS or invalid links render as text. */ }
}

/** Catalog documents get common static GitHub HTML but only their host-approved
 * image URLs. The startup/announcement and ordinary session profiles stay unchanged. */
export function CatalogReadmeMarkdown({ markdown, baseHref, imageHref }: { markdown: string; baseHref: string; imageHref: (source: string) => string | undefined }) {
	// The static document may reference the same file repeatedly. Keep a budget
	// of distinct approved URLs across all of its rendered Markdown blocks.
	const images = new Set<string>();
	return <MarkdownDisplayOnlyContext.Provider value={true}>
		<MessageResponse mode="static" skipHtml={false} rehypePlugins={readmeRehypePlugins} allowedElements={readmeElements}
			plugins={{ cjk: streamdownPlugins.cjk }} components={getReadmeComponents()} controls={false}
			urlTransform={(value, key) => {
				if (key === "href") return resolveLink(value, baseHref);
				if (key !== "src") return;
				const href = imageHref(value);
				if (!href || (!images.has(href) && images.size >= COMMUNITY_README_IMAGE_COUNT)) return;
				images.add(href);
				return href;
			}}>{markdown}</MessageResponse>
	</MarkdownDisplayOnlyContext.Provider>;
}

/** Use the session renderer's prose typography while keeping remote documents
 * passive: no HTML, images, embeds or rich fences. Only explicit link clicks
 * can navigate externally. The optional base is a pinned document source. */
export function PassiveMarkdown({ markdown, baseHref }: { markdown: string; baseHref?: string }) {
	return <MarkdownDisplayOnlyContext.Provider value={true}>
		<MessageResponse mode="static" skipHtml rehypePlugins={[]} allowedElements={plainMarkdown}
			// Keep remote documents out of the shared code plugin's token cache.
			// CodeBlock still renders its standard plain source body and line numbers.
			plugins={{ cjk: streamdownPlugins.cjk }} components={getMarkdownComponents()} controls={false}
			urlTransform={(value, key) => key === "href" ? resolveLink(value, baseHref) : undefined}>{markdown}</MessageResponse>
	</MarkdownDisplayOnlyContext.Provider>;
}
