import Link from "next/link";

/** A session link that names no stored session — a deleted chat, or a link
 *  that was cut short — says so in words and offers the way back, instead of
 *  Next's bare 404 (owner, 2026-11-29: "404 fix it"). */
export default function NotFound() {
	return (
		<main className="mx-auto flex min-h-dvh w-full max-w-md flex-col items-center justify-center gap-3 px-6 text-center">
			<p className="font-mono text-xs uppercase tracking-wide text-muted-foreground">404</p>
			<h1 className="text-lg font-medium">This page is not here.</h1>
			<p className="text-sm text-muted-foreground">
				The session may have been deleted, or the link is incomplete.
			</p>
			<Link href="/" className="rounded-md border px-3 py-1.5 text-sm hover:bg-accent">
				Back to sessions
			</Link>
		</main>
	);
}
