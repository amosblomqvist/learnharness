import { useMemo } from "react";
import { Outlet, useRouter as useTanRouter, useRouterState } from "@tanstack/react-router";
import { AppShell, SidebarProvider } from "@/components/sidebar";
import { ActivityProvider } from "@/components/activity-dock";
import { ServerEventsProvider } from "@/components/server-events";
import { AppearanceProvider } from "@/components/settings/appearance";
import UpdateBanner from "@/components/update-banner";
import { PluginsProvider } from "@/components/plugins";
import { PathnameContext, RouterContext, type AppRouter } from "@/components/navigation";
import { readBoot } from "./boot";

// Read once: the theme the server rendered onto <html> before any script ran.
const boot = readBoot();

/** The providers app/layout.tsx used to render, with the navigation seam
 * (components/navigation.tsx) bridged to TanStack Router. */
export function RootLayout() {
	const router = useTanRouter();
	// The path of the page on screen: it moves when the new route's data has
	// loaded and the page swaps, not when the URL changes (Next's usePathname).
	const pathname = useRouterState({ select: (s) => s.resolvedLocation?.pathname ?? s.location.pathname });
	const appRouter = useMemo<AppRouter>(
		() => ({
			push: (href) => {
				router.history.push(href);
			},
		}),
		[router],
	);
	return (
		<RouterContext.Provider value={appRouter}>
			<PathnameContext.Provider value={pathname}>
				{/* The notification channel rides OUTSIDE everything: sidebar, dock,
					 and pages all subscribe as the polls retire (push S3, 2026-10-02). */}
				<ServerEventsProvider>
					<PluginsProvider>
						<AppearanceProvider initialAppearance={boot.appearance} initialTheme={boot.theme}>
							<SidebarProvider>
								<ActivityProvider>
									<AppShell>
										<Outlet />
									</AppShell>
								</ActivityProvider>
							</SidebarProvider>
						</AppearanceProvider>
					</PluginsProvider>
				</ServerEventsProvider>
				{/* Auto-update banner (Wave C): fixed card, Electron-only pushes. */}
				<UpdateBanner />
			</PathnameContext.Provider>
		</RouterContext.Provider>
	);
}
