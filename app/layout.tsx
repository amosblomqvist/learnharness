import type { Metadata, Viewport } from "next";
import { JetBrains_Mono, Source_Sans_3 } from "next/font/google";
import { connection } from "next/server";
import "katex/dist/katex.min.css";
import "./globals.css";
import { AppShell, SidebarProvider } from "@/components/sidebar";
import { ActivityProvider } from "@/components/activity-dock";
import { ServerEventsProvider } from "@/components/server-events";
import { AppearanceProvider } from "@/components/settings/appearance";
import UpdateBanner from "@/components/update-banner";
import { PluginsProvider } from "@/components/plugins";
import { readThemeBoot, SYSTEM_MODE_SCRIPT } from "@/src/server";

// Chrome = JetBrains Mono, teaching prose = Source Sans 3, titles = CMU
// Serif (the bundled lh-cmu @font-face in globals.css — no CDN).
const ui = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains" });
const prose = Source_Sans_3({ subsets: ["latin"], variable: "--font-sans3" });

export const metadata: Metadata = {
	title: "Learning Harness",
	description: "A teacher agent with a memory — sessions, quizzes, and a knowledge graph of what you know.",
	icons: { apple: "/apple-icon.png" },
	// Home-screen app on iPhone; the manifest link itself is in <head> below.
	appleWebApp: { capable: true, title: "LearnHarness", statusBarStyle: "default" },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
	// The theme is server-rendered — its class AND its color variables —
	// so no first frame ever shows the wrong theme. connection(): the
	// record and the theme files are per-machine disk state — without it a
	// prerendered route (settings) would bake the BUILD machine's record.
	await connection();
	const { appearance, customs, mode, vars, systemCss } = readThemeBoot();
	return (
		<html
			lang="en"
			className={`${mode ?? ""} ${ui.variable} ${prose.variable}`.trim()}
			style={vars as React.CSSProperties}
			suppressHydrationWarning
		>
			{/* "system" theme: the OS decides — both palettes ride a media
			    query and the script sets the dark/light class before paint. */}
			<head>
				{/* With credentials: a sign-in proxy in front would refuse it otherwise. */}
				<link rel="manifest" href="/manifest.webmanifest" crossOrigin="use-credentials" />
				{mode === null && <>
					<script dangerouslySetInnerHTML={{ __html: SYSTEM_MODE_SCRIPT }} />
					<style dangerouslySetInnerHTML={{ __html: systemCss }} />
				</>}
			</head>
			<body className="min-h-dvh antialiased">
			{/* The notification channel rides OUTSIDE everything: sidebar, dock,
				 and pages all subscribe as the polls retire (push S3, 2026-10-02). */}
			<ServerEventsProvider>
				<PluginsProvider>
					<AppearanceProvider initialAppearance={appearance} initialCustoms={customs} initialMode={mode}>
						<SidebarProvider>
							<ActivityProvider>
								<AppShell>{children}</AppShell>
							</ActivityProvider>
						</SidebarProvider>
					</AppearanceProvider>
				</PluginsProvider>
			</ServerEventsProvider>
			{/* Auto-update banner (Wave C): fixed card, Electron-only pushes. */}
			<UpdateBanner />
		</body>
		</html>
	);
}
