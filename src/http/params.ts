/** Next-style route patterns → Hono paths and `params` objects. */

export type RouteParams = Record<string, string | string[]>;

const DYNAMIC = /^\[([A-Za-z0-9_]+)\]$/;
const CATCH_ALL = /^\[\.\.\.([A-Za-z0-9_]+)\]$/;

/** `/api/chats/[id]/x` → `/api/chats/:id/x`; `[...file]` → `:file{.+}`. */
export function toHonoPath(pattern: string): string {
	return pattern
		.split("/")
		.map((part) => {
			const rest = CATCH_ALL.exec(part);
			if (rest) return `:${rest[1]}{.+}`;
			const one = DYNAMIC.exec(part);
			return one ? `:${one[1]}` : part;
		})
		.join("/");
}

/** Static segments rank before dynamic, dynamic before catch-all, as in
 * Next's router. Sort with this before registering. */
export function compareSpecificity(a: string, b: string): number {
	const rank = (part: string | undefined) => (part === undefined ? -1 : CATCH_ALL.test(part) ? 2 : DYNAMIC.test(part) ? 1 : 0);
	const pa = a.split("/"),
		pb = b.split("/");
	for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
		const d = rank(pa[i]) - rank(pb[i]);
		if (d !== 0) return d;
	}
	return a < b ? -1 : a > b ? 1 : 0;
}

/** The `params` Next hands a route handler: single segments as strings,
 * catch-alls as an array of segments, each percent-decoded on its own (so an
 * encoded `%2F` stays inside its segment). Returns undefined when the path
 * does not match the pattern or a segment is malformed percent-encoding. */
export function extractParams(pattern: string, pathname: string): RouteParams | undefined {
	const want = pattern.split("/");
	const have = pathname.split("/");
	const params: RouteParams = {};
	for (let i = 0; i < want.length; i++) {
		const part = want[i]!;
		const rest = CATCH_ALL.exec(part);
		if (rest) {
			const tail = have.slice(i);
			if (tail.length === 0 || tail.some((s) => s === "")) return undefined;
			try {
				params[rest[1]!] = tail.map(decodeURIComponent);
			} catch {
				return undefined;
			}
			return params;
		}
		const segment = have[i];
		if (segment === undefined) return undefined;
		const one = DYNAMIC.exec(part);
		if (one) {
			if (segment === "") return undefined;
			try {
				params[one[1]!] = decodeURIComponent(segment);
			} catch {
				return undefined;
			}
		} else if (segment !== part) return undefined;
	}
	return have.length === want.length ? params : undefined;
}
