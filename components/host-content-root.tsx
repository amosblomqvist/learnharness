"use client";

import { createContext, useLayoutEffect, useState, type ReactNode } from "react";

/** The content column, excluding the sidebar. */
export const HostContentRootContext = createContext<HTMLElement | null>(null);

// Aborts on route change even when Next keeps the old page alive in Activity.
export interface HostRouteLifetime { pathname: string; signal: AbortSignal }
export const HostRouteLifetimeContext = createContext<HostRouteLifetime | null>(null);

export function HostRouteLifetimeProvider({ pathname, children }: { pathname: string; children: ReactNode }) {
	const [current, setCurrent] = useState<HostRouteLifetime | null>(null);
	useLayoutEffect(() => {
		const lifetime = new AbortController();
		setCurrent({ pathname, signal: lifetime.signal });
		return () => lifetime.abort();
	}, [pathname]);
	return <HostRouteLifetimeContext.Provider value={current?.pathname === pathname ? current : null}>{children}</HostRouteLifetimeContext.Provider>;
}
