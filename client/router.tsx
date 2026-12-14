import { createRootRoute, createRoute, createRouter, Link, redirect, useRouter } from "@tanstack/react-router";
import { Chat } from "@/components/chat";
import { Home } from "@/components/home";
import { NewSession } from "@/components/new-session";
import { PluginViewScreen } from "@/components/plugin-view";
import { loadChat, loadConfigured, loadHome } from "./data";
import { RootLayout } from "./root";

/** Search params stay plain strings (`?prompt=123` is the text "123", not a number). */
const parseSearch = (search: string): Record<string, string> => Object.fromEntries(new URLSearchParams(search));
const stringifySearch = (search: Record<string, unknown>): string => {
	const query = new URLSearchParams(
		Object.entries(search)
			.filter(([, v]) => v !== undefined)
			.map(([k, v]) => [k, String(v)]),
	).toString();
	return query ? `?${query}` : "";
};
const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

function Centered({ children }: { children: React.ReactNode }) {
	return <div className="flex h-dvh items-center justify-center px-6 text-center font-ui text-sm text-muted-foreground">{children}</div>;
}

/** Next's notFound() page, in the app's own chrome. */
function NotFoundView() {
	return (
		<Centered>
			<div className="space-y-3">
				<p className="text-foreground">This page could not be found.</p>
				<Link to="/" className="inline-block underline">
					Back to home
				</Link>
			</div>
		</Centered>
	);
}

function ErrorView({ error }: { error: unknown }) {
	const router = useRouter();
	return (
		<Centered>
			<div className="space-y-3">
				<p className="text-foreground">Something went wrong loading this page.</p>
				<p>{error instanceof Error ? error.message : String(error)}</p>
				<button type="button" className="underline" onClick={() => void router.invalidate()}>
					Try again
				</button>
			</div>
		</Centered>
	);
}

// Data arrives after the shell, not with the HTML. The pending view shows only
// when a load outlasts defaultPendingMs, so a warm local load never flashes it.
const PendingView = () => <Centered>Loading…</Centered>;

const rootRoute = createRootRoute({ component: RootLayout });

// force-dynamic parity: every visit reads fresh state (gcTime 0 = no cached match to paint first).
const fresh = { gcTime: 0, staleTime: 0 } as const;

const homeRoute = createRoute({
	...fresh,
	getParentRoute: () => rootRoute,
	path: "/",
	loader: loadHome,
	component: function HomePage() {
		const { configured, rendering } = homeRoute.useLoaderData();
		return <Home initialConfigured={configured} rendering={rendering} />;
	},
});

/**
 * The draft view behind "+ New session": NO session is created until the
 * first message is sent. The static segment beats the dynamic $id route.
 */
const newChatRoute = createRoute({
	...fresh,
	getParentRoute: () => rootRoute,
	path: "/chat/new",
	loader: loadConfigured,
	validateSearch: (search: Record<string, unknown>) => ({ ...(text(search.mode) !== undefined && { mode: text(search.mode)! }) }),
	component: function NewSessionPage() {
		const { configured } = newChatRoute.useLoaderData();
		const { mode } = newChatRoute.useSearch();
		return <NewSession initialConfigured={configured} mode={mode === "practice" ? "practice" : "teach"} />;
	},
});

const chatRoute = createRoute({
	...fresh,
	getParentRoute: () => rootRoute,
	path: "/chat/$id",
	loader: ({ params }) => loadChat(params.id),
	validateSearch: (search: Record<string, unknown>) => ({ ...(text(search.prompt) !== undefined && { prompt: text(search.prompt)! }) }),
	component: function ChatPage() {
		const chat = chatRoute.useLoaderData();
		const { prompt } = chatRoute.useSearch();
		return (
			<Chat
				key={chat.id}
				chatId={chat.id}
				title={chat.title}
				kind={chat.kind}
				initialMessages={chat.messages}
				initialError={chat.turnError}
				initialConfigured={chat.configured}
				initialPrompt={prompt}
				// A teacher turn that outlived its client: the remounted view must
				// attach (busy shimmer + poll), never resurrect the stale record.
				initiallyInFlight={chat.turnInFlight}
				initiallyCompacting={chat.compacting}
			/>
		);
	},
});

const pluginViewRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/plugins/$pluginId/$viewId",
	component: function PluginPage() {
		const { pluginId, viewId } = pluginViewRoute.useParams();
		return <PluginViewScreen pluginId={pluginId} viewId={viewId} />;
	},
});

/** The settings surface is a dialog over the app (modal-only, no page); the URL
 * stays routed but redirects, opened via the sidebar row or mod+,. */
const settingsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/settings",
	beforeLoad: () => {
		throw redirect({ to: "/chat/new", replace: true });
	},
});

const routeTree = rootRoute.addChildren([homeRoute, newChatRoute, chatRoute, pluginViewRoute, settingsRoute]);

export const router = createRouter({
	routeTree,
	parseSearch,
	stringifySearch,
	// defaultPendingMinMs 0: TanStack's own default holds the pending view for 500ms.
	defaultPendingMs: 1000,
	defaultPendingMinMs: 0,
	defaultPendingComponent: PendingView,
	defaultErrorComponent: ErrorView,
	defaultNotFoundComponent: NotFoundView,
});

declare module "@tanstack/react-router" {
	interface Register {
		router: typeof router;
	}
}
