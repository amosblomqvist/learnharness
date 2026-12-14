"use client";

import { createContext, useContext, type AnchorHTMLAttributes, type MouseEvent, type ReactNode } from "react";

/**
 * The app's navigation seam. Components read the path and push hrefs through
 * these hooks, never through a router library: the SPA (client/router.tsx)
 * provides both contexts from TanStack Router; tests provide them directly.
 * Without a provider the path falls back to window.location and push does a
 * full-page assignment, so a component still works in a bare document.
 */
export interface AppRouter {
	push(href: string): void;
}

export const PathnameContext = createContext<string | null>(null);
export const RouterContext = createContext<AppRouter | null>(null);

const fallbackRouter: AppRouter = {
	push: (href) => {
		window.location.assign(href);
	},
};

export function usePathname(): string {
	const path = useContext(PathnameContext);
	return path ?? (typeof window === "undefined" ? "/" : window.location.pathname);
}

export function useRouter(): AppRouter {
	return useContext(RouterContext) ?? fallbackRouter;
}

/** A same-origin anchor: a plain left click navigates in-app, anything else
 * (modifier keys, middle click, target=_blank, download) stays the browser's. */
export function Link({
	href,
	onClick,
	children,
	...rest
}: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & { href: string; children?: ReactNode }) {
	const router = useRouter();
	const handle = (event: MouseEvent<HTMLAnchorElement>) => {
		onClick?.(event);
		if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
		if (rest.target && rest.target !== "_self") return;
		if (rest.download !== undefined) return;
		event.preventDefault();
		router.push(href);
	};
	return (
		<a href={href} onClick={handle} {...rest}>
			{children}
		</a>
	);
}
