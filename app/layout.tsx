import type { Metadata } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { JetBrains_Mono, Source_Sans_3 } from "next/font/google";
import localFont from "next/font/local";
import { connection } from "next/server";
import "katex/dist/katex.min.css";
import "./globals.css";
import { AppShell, SidebarProvider } from "@/components/sidebar";
import { ActivityProvider } from "@/components/activity-dock";
import { ServerEventsProvider } from "@/components/server-events";
import { AppearanceProvider } from "@/components/settings/appearance";
import UpdateBanner from "@/components/update-banner";
import { PluginsProvider } from "@/components/plugins";
import { readThemeBoot } from "@/src/server";

// Chrome = JetBrains Mono, teaching prose = Source Sans 3, titles = CMU
// Serif (the bundled lh-cmu @font-face in globals.css — no CDN).
const ui = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains" });
const prose = Source_Sans_3({ subsets: ["latin"], variable: "--font-sans3" });

// Korean UI uses Pretendard Variable for proper Hangul rendering (inc-21).
// Scoped to :lang(ko) so English/Russian/Arabic typography remain untouched.
const pretendard = localFont({
	src: "../app/fonts/PretendardVariable.woff2",
	variable: "--font-pretendard",
	display: "swap",
});

// The brand stays untranslated (LearnHarness); the description follows the
// stored UI language (i18n wave).
export async function generateMetadata(): Promise<Metadata> {
	const t = await getTranslations("meta");
	return {
		title: "Learning Harness",
		description: t("description"),
	};
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
	// The theme is server-rendered — its class AND its color variables —
	// so no first frame ever shows the wrong theme. connection(): the
	// record and the theme files are per-machine disk state — without it a
	// prerendered route (settings) would bake the BUILD machine's record.
	await connection();
	const { appearance, theme, vars } = readThemeBoot();
	// The locale rides the same request-time disk read (src/i18n/request.ts
	// resolves it from the settings record; getLocale/getMessages return
	// what that config produced for THIS request).
	const locale = await getLocale();
	const messages = await getMessages();
	
	// Direction follows the active UI locale per inc-20 Google ruling Q5:
	// Arabic gets rtl, English/Russian/Korean get ltr. This sets the inherited default
	// while inc-19's per-block bidi computation still overrides individual elements.
	const dir = locale === "ar" ? "rtl" : "ltr";
	
	// Korean UI uses Pretendard Variable for proper Hangul rendering (inc-21).
	// Applied only when lang="ko" so other locales keep their original typography.
	const fontClass = locale === "ko" ? pretendard.variable : "";
	
	return (
		<html
			lang={locale}
			dir={dir}
			className={`${theme.mode} ${ui.variable} ${prose.variable} ${fontClass}`}
			style={vars as React.CSSProperties}
			suppressHydrationWarning
		>
			<body className="min-h-dvh antialiased">
			{/* The i18n provider wraps EVERYTHING translated, including the
				 update banner (i18n wave). */}
			<NextIntlClientProvider locale={locale} messages={messages}>
				{/* The notification channel rides OUTSIDE everything: sidebar, dock,
					 and pages all subscribe as the polls retire (push S3, 2026-10-02). */}
				<ServerEventsProvider>
					<PluginsProvider>
						<AppearanceProvider initialAppearance={appearance} initialTheme={theme}>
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
			</NextIntlClientProvider>
		</body>
		</html>
	);
}
