import type { Metadata } from "next";
import { DM_Mono, Inter } from "next/font/google";
import { connection } from "next/server";
import "katex/dist/katex.min.css";
import "./globals.css";
import { AppShell, SidebarProvider } from "@/components/sidebar";
import { ActivityProvider } from "@/components/activity-dock";
import { ServerEventsProvider } from "@/components/server-events";
import { AppearanceProvider } from "@/components/settings/appearance";
import { readSettingsRecord } from "@/src/server";

// Interface = Inter, numbers = DM Mono, reading text and titles = CMU
// Concrete (bundled @font-face in globals.css — no CDN).
const ui = Inter({ subsets: ["latin"], variable: "--font-inter" });
const mono = DM_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-dmmono" });

export const metadata: Metadata = {
	title: "Just Learn Things",
	description: "A teacher agent with a memory — sessions, quizzes, and a knowledge graph of what you know.",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
	// connection(): the settings record is per-machine disk state — without
	// it a prerendered route (settings) would bake the BUILD machine's record.
	await connection();
	const appearance = readSettingsRecord()?.appearance;
	return (
		<html lang="en" className={`dark ${ui.variable} ${mono.variable}`} suppressHydrationWarning>
			<body className="min-h-dvh antialiased">
			{/* The notification channel rides OUTSIDE everything: sidebar, dock,
				 and pages all subscribe as the polls retire (push S3, 2026-10-02). */}
			<ServerEventsProvider>
				<AppearanceProvider initialAppearance={appearance}>
					<SidebarProvider>
						<ActivityProvider>
							<AppShell>{children}</AppShell>
						</ActivityProvider>
					</SidebarProvider>
				</AppearanceProvider>
			</ServerEventsProvider>
			{/* Auto-update banner (Wave C): fixed card, Electron-only pushes. */}
		</body>
		</html>
	);
}
