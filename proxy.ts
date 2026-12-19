import { NextResponse, type NextRequest } from "next/server";
import { apiRequestRefusal, pageRequestRefusal } from "./src/server/desktop-access.ts";

function apiPath(pathname: string): boolean {
	const paths = [pathname];
	try { paths.push(decodeURIComponent(pathname)); } catch { /* Malformed encoding is not an API path. */ }
	return paths.some((path) => path === "/api" || path.startsWith("/api/"));
}

/** Protects API methods, including SSE and spending/settings routes, and page
 * renders (Host allowlist against DNS rebinding). The one streamed document
 * route enforces the identical all-method request policy inside its handler,
 * avoiding Next's silently truncated Proxy body clone. No public callback or
 * worker bypass: legitimate self-HTTP still needs the capability. */
export function proxy(request: NextRequest) {
	const refusal = apiPath(request.nextUrl.pathname)
		? apiRequestRefusal(request)
		: pageRequestRefusal(request);
	if (refusal) {
		return NextResponse.json(
			{ error: refusal },
			{ status: 403, headers: { "Cache-Control": "no-store" } },
		);
	}
	return NextResponse.next();
}

export const config = {
	// Keep /api itself covered; exempt only the exact streamed endpoint, not
	// the documents subtree or other plugin routes. Page/document and RSC
	// requests are matched for the Host allowlist; Next internals and static
	// assets bypass Proxy. Must remain static literals.
	matcher: [
		"/api",
		"/api/((?!plugins/[^/]+/documents/markdown/?$).*)",
		"/((?!api(?:/|$)|_next(?:/|$)|favicon\\.ico$|icon\\.svg$|plugin-loader\\.js$|fonts/|siwc/|worklets/|(?:[^/]+\\.(?:ico|png|jpe?g|gif|svg|webp|woff2?|ttf|otf|css|js|map|txt|xml|json|wasm))$).*)",
	],
};
