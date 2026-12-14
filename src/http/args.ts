import { parseArgs } from "node:util";

/** `-H/--hostname` and `-p/--port` for the dev and production server entries
 * (`npm run dev -- -H 0.0.0.0`). Unknown flags are ignored. */
export function listenArgs(args: readonly string[] = process.argv.slice(2)): { hostname?: string; port?: string } {
	const { values } = parseArgs({
		args: [...args],
		options: { hostname: { type: "string", short: "H" }, port: { type: "string", short: "p" } },
		strict: false,
	});
	return {
		hostname: typeof values.hostname === "string" ? values.hostname : undefined,
		port: typeof values.port === "string" ? values.port : undefined,
	};
}

/** Next loaded these into process.env for `dev` and `start`; the Hono entries
 * do the same, in Next's order and precedence: `.env.$NODE_ENV.local`,
 * `.env.local` (not under test), `.env.$NODE_ENV`, `.env`. An earlier file wins
 * over a later one and the real environment wins over all of them (Node's
 * loadEnvFile never overwrites). Skipped in the packaged server, which has no
 * such files. `mode` is the NODE_ENV default of the entry. */
export function loadDotEnv(directory: string, mode: "development" | "production", env: NodeJS.ProcessEnv = process.env): void {
	if (env.LH_DESKTOP_SERVER === "1") return;
	const nodeEnv = env.NODE_ENV || mode;
	const names = [`.env.${nodeEnv}.local`, ...(nodeEnv === "test" ? [] : [".env.local"]), `.env.${nodeEnv}`, ".env"];
	for (const name of names) {
		try {
			process.loadEnvFile(`${directory}/${name}`);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
}
