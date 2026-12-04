"use client";

import { defaultRehypePlugins, type Components, type StreamdownProps } from "streamdown";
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
		img: ({ src, alt, width, title }) => {
			const pixels = Number(width);
			// urlTransform supplies only an approved same-origin image URL.
			if (typeof src !== "string" || !src.startsWith("/api/plugin-catalog/")) return alt ? <span className="text-muted-foreground">{alt}</span> : null;
			// eslint-disable-next-line @next/next/no-img-element -- bounded host endpoint, not a remote image optimizer
			return <img src={src} alt={alt ?? ""} title={title} width={Number.isInteger(pixels) && pixels > 0 && pixels <= 4096 ? pixels : undefined} loading="lazy" decoding="async" className="inline-block max-w-full h-auto" />;
		},
	};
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
	return <MarkdownDisplayOnlyContext.Provider value={true}>
		<MessageResponse mode="static" skipHtml={false} rehypePlugins={readmeRehypePlugins} allowedElements={readmeElements}
			plugins={{ cjk: streamdownPlugins.cjk }} components={getReadmeComponents()} controls={false}
			urlTransform={(value, key) => key === "href" ? resolveLink(value, baseHref) : key === "src" ? imageHref(value) : undefined}>{markdown}</MessageResponse>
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
