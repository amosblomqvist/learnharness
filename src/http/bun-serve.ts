/** Bun.serve for the server entry when it runs under Bun (the native macOS
 * app). Null under Node, so server.ts keeps @hono/node-server there. */
type Fetch = (request: Request) => Response | Promise<Response>;
type BunServer = { port: number; hostname: string; stop(closeActiveConnections?: boolean): void };
type BunRuntime = { serve(options: { fetch: Fetch; port: number; hostname: string; idleTimeout: number }): BunServer };

const runtime = (globalThis as { Bun?: BunRuntime }).Bun;

export const bunServe = runtime
	? (fetch: Fetch, port: number, hostname: string, onListening: (info: { address: string; port: number }) => void) => {
			// idleTimeout 0: chat replies are long-lived event streams; Bun's default
			// (10 s without bytes) would cut a turn that waits on a slow model.
			const server = runtime.serve({ fetch, port, hostname, idleTimeout: 0 });
			onListening({ address: server.hostname, port: server.port });
			return { close: () => server.stop() };
		}
	: null;
