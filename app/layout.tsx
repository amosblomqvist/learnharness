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

const ui = Inter({ subsets: ["latin"], variable: "--font-inter" });
const mono = DM_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-dmmono" });

export const metadata: Metadata = {
	title: "Just Learn Things",
	description: "A teacher agent with a memory — sessions, quizzes, and a knowledge graph of what you know.",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
	// Without connection(), a prerendered route would bake in the build machine's settings.
	await connection();
	const appearance = readSettingsRecord()?.appearance;
	return (
		<html lang="en" className={`dark ${ui.variable} ${mono.variable}`} suppressHydrationWarning>
			<body className="min-h-dvh antialiased">
			{/* Outside everything so the sidebar, dock and pages can all subscribe. */}
			<ServerEventsProvider>
				<AppearanceProvider initialAppearance={appearance}>
					<SidebarProvider>
						<ActivityProvider>
							<AppShell>{children}</AppShell>
						</ActivityProvider>
					</SidebarProvider>
				</AppearanceProvider>
			</ServerEventsProvider>
		</body>
		</html>
	);
}
