/** Stable desktop localhost port selection and Electron main wiring. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as net from "node:net";
import type { AddressInfo } from "node:net";
import { dirname } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

const mainFile = fileURLToPath(new URL("../electron/main.cjs", import.meta.url));
const mainSource = readFileSync(mainFile, "utf8");
const mainRequire = createRequire(mainFile);
const desktopPortFile = fileURLToPath(new URL("../electron/desktop-port.cjs", import.meta.url));
const desktopPortSource = readFileSync(desktopPortFile, "utf8");

type DesktopPortModule = {
	DEFAULT_DESKTOP_PORT: number;
	parsePreferredPort: (env?: Record<string, string | undefined>) => number;
	probePort: (port: number, host?: string) => Promise<number>;
	hasActiveListener: (port: number, host?: string, timeoutMs?: number) => Promise<boolean>;
	pickDesktopPort: (options?: {
		preferredPort?: number;
		env?: Record<string, string | undefined>;
		host?: string;
	}) => Promise<number>;
};

const loadDesktopPort = (): DesktopPortModule => mainRequire("./desktop-port.cjs");

function loadDesktopPortWithFakeNet(fakeNet: Record<string, unknown>): DesktopPortModule {
	const moduleObj: { exports: unknown } = { exports: {} };
	const context = {
		require: (id: string) => (id === "node:net" ? fakeNet : mainRequire(id)),
		module: moduleObj,
		exports: moduleObj.exports,
		process,
		setTimeout,
		clearTimeout,
	};
	runInNewContext(desktopPortSource, context, { filename: desktopPortFile });
	return moduleObj.exports as DesktopPortModule;
}

async function holdPort(port = 0, host = "127.0.0.1"): Promise<{ port: number; close: () => Promise<void> }> {
	const server = net.createServer();
	const sockets = new Set<net.Socket>();
	server.on("connection", socket => {
		sockets.add(socket);
		socket.once("close", () => sockets.delete(socket));
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(port, host, () => {
			server.off("error", reject);
			resolve();
		});
	});
	const boundPort = (server.address() as AddressInfo).port;
	return {
		port: boundPort,
		close: () => {
			for (const socket of sockets) socket.destroy();
			return new Promise<void>((resolve, reject) => server.close(err => (err ? reject(err) : resolve())));
		},
	};
}

async function allocateFreePort(): Promise<number> {
	const held = await holdPort(0);
	await held.close();
	return held.port;
}

describe("desktop localhost port selection", () => {
	it("parses valid LH_PORT overrides and falls back to DEFAULT_DESKTOP_PORT on invalid values", () => {
		const { DEFAULT_DESKTOP_PORT, parsePreferredPort } = loadDesktopPort();
		assert.equal(Number.isInteger(DEFAULT_DESKTOP_PORT), true);
		assert.ok(DEFAULT_DESKTOP_PORT >= 1024 && DEFAULT_DESKTOP_PORT <= 65535);
		assert.equal(parsePreferredPort({}), DEFAULT_DESKTOP_PORT);
		assert.equal(parsePreferredPort({ LH_PORT: "45123" }), 45123);
		assert.equal(parsePreferredPort({ LH_PORT: " 45123 " }), 45123);
		assert.equal(parsePreferredPort({ LH_PORT: "1" }), 1);
		assert.equal(parsePreferredPort({ LH_PORT: "65535" }), 65535);
		for (const invalid of ["", "   ", "abc", "0", "-1", "65536", "99999", "43127.5", "43127px", "0x100"]) {
			assert.equal(parsePreferredPort({ LH_PORT: invalid }), DEFAULT_DESKTOP_PORT, `invalid LH_PORT=${JSON.stringify(invalid)}`);
		}
	});

	it("returns the same preferred port across consecutive launches and leaves no socket open", async () => {
		const { pickDesktopPort } = loadDesktopPort();
		const preferred = await allocateFreePort();

		const first = await pickDesktopPort({ preferredPort: preferred });
		const second = await pickDesktopPort({ preferredPort: preferred });
		assert.equal(first, preferred);
		assert.equal(second, preferred);

		// Proves no listening socket was leaked by pickDesktopPort.
		const probe = await holdPort(preferred);
		await probe.close();
	});

	it("falls back to an ephemeral free port when the preferred port is in use", async () => {
		const { pickDesktopPort } = loadDesktopPort();
		const occupied = await holdPort(0);
		try {
			const picked = await pickDesktopPort({ preferredPort: occupied.port });
			assert.notEqual(picked, occupied.port);
			assert.ok(Number.isInteger(picked) && picked > 0 && picked <= 65535);

			// Proves the fallback probe closed its temporary socket cleanly.
			const probe = await holdPort(picked);
			await probe.close();
		} finally {
			await occupied.close();
		}
	});

	it("honors LH_PORT when free and falls back cleanly when LH_PORT is occupied", async () => {
		const { pickDesktopPort } = loadDesktopPort();
		const free = await allocateFreePort();
		assert.equal(await pickDesktopPort({ env: { LH_PORT: String(free) } }), free);

		const occupied = await holdPort(0);
		try {
			const fallback = await pickDesktopPort({ env: { LH_PORT: String(occupied.port) } });
			assert.notEqual(fallback, occupied.port);
			assert.ok(Number.isInteger(fallback) && fallback > 0 && fallback <= 65535);
		} finally {
			await occupied.close();
		}
	});

	it("falls back to an ephemeral free port when another process listens on 0.0.0.0:<preferredPort>", async () => {
		const { pickDesktopPort } = loadDesktopPort();
		const wildcard = await holdPort(0, "0.0.0.0");
		try {
			const picked = await pickDesktopPort({ preferredPort: wildcard.port });
			assert.notEqual(picked, wildcard.port);
			assert.ok(Number.isInteger(picked) && picked > 0 && picked <= 65535);

			const probe = await holdPort(picked);
			await probe.close();
		} finally {
			await wildcard.close();
		}
	});

	it("checks for an active listener before binding the preferred port", async () => {
		const events: string[] = [];
		const fakeNet = {
			connect({ host, port }: { host: string; port: number }) {
				events.push(`connect:${host}:${port}`);
				const sock = Object.assign(new EventEmitter(), {
					setTimeout() {},
					destroy() {},
				});
				queueMicrotask(() => sock.emit("connect"));
				return sock;
			},
			createServer() {
				const srv = Object.assign(new EventEmitter(), {
					boundPort: 0,
					listen(port: number, host: string, cb: () => void) {
						events.push(`listen:${host}:${port}`);
						this.boundPort = port === 0 ? 54321 : port;
						queueMicrotask(cb);
					},
					address() {
						return { port: this.boundPort };
					},
					close(cb?: (err?: Error) => void) {
						queueMicrotask(() => cb?.());
					},
				});
				return srv;
			},
		};

		const { pickDesktopPort } = loadDesktopPortWithFakeNet(fakeNet);
		const picked = await pickDesktopPort({ preferredPort: 43127 });
		assert.equal(picked, 54321);
		assert.deepEqual(events, ["connect:127.0.0.1:43127", "listen:127.0.0.1:0"]);
	});

	it("destroys incoming connections during bind/close so probePort and pickDesktopPort never deadlock", async () => {
		let destroyedCount = 0;
		const fakeNet = {
			connect() {
				const sock = Object.assign(new EventEmitter(), {
					setTimeout() {},
					destroy() {},
				});
				queueMicrotask(() => sock.emit("error", Object.assign(new Error("refused"), { code: "ECONNREFUSED" })));
				return sock;
			},
			createServer() {
				let activeConnections = 0;
				let pendingClose: ((err?: Error) => void) | null = null;
				const emitter = new EventEmitter();
				const srv = Object.assign(emitter, {
					boundPort: 0,
					listen(port: number, _host: string, cb: () => void) {
						srv.boundPort = port === 0 ? 55555 : port;
						// Simulate a client connecting right as the probe socket starts listening.
						activeConnections += 1;
						const incoming = {
							destroy() {
								destroyedCount += 1;
								activeConnections -= 1;
								if (activeConnections === 0 && pendingClose) {
									const finish = pendingClose;
									pendingClose = null;
									queueMicrotask(() => finish());
								}
							},
						};
						emitter.emit("connection", incoming);
						queueMicrotask(cb);
					},
					address() {
						return { port: srv.boundPort };
					},
					close(cb?: (err?: Error) => void) {
						if (activeConnections === 0) queueMicrotask(() => cb?.());
						else pendingClose = cb ?? null;
					},
				});
				return srv;
			},
		};

		const { pickDesktopPort, probePort } = loadDesktopPortWithFakeNet(fakeNet);
		assert.equal(await probePort(43127), 43127);
		assert.equal(await pickDesktopPort({ preferredPort: 43128 }), 43128);
		assert.equal(destroyedCount, 2);
	});

	it("handles AggregateError and repeated socket errors safely in hasActiveListener", async () => {
		const scenarios: Array<{ errors: unknown[]; expected: boolean }> = [
			{
				errors: [
					new AggregateError(
						[
							Object.assign(new Error("v6 refused"), { code: "ECONNREFUSED" }),
							Object.assign(new Error("v4 refused"), { code: "ECONNREFUSED" }),
						],
						"all refused",
					),
					Object.assign(new Error("late socket error"), { code: "ECONNRESET" }),
				],
				expected: false,
			},
			{
				errors: [
					new AggregateError(
						[
							Object.assign(new Error("v6 refused"), { code: "ECONNREFUSED" }),
							Object.assign(new Error("v4 timeout"), { code: "ETIMEDOUT" }),
						],
						"mixed errors",
					),
				],
				expected: true,
			},
			{
				errors: [new AggregateError([], "empty aggregate")],
				expected: true,
			},
		];

		for (const scenario of scenarios) {
			const fakeNet = {
				connect() {
					const sock = Object.assign(new EventEmitter(), {
						setTimeout() {},
						destroy() {},
					});
					queueMicrotask(() => {
						for (const err of scenario.errors) sock.emit("error", err);
					});
					return sock;
				},
			};
			const { hasActiveListener } = loadDesktopPortWithFakeNet(fakeNet);
			assert.equal(await hasActiveListener(43127, "localhost"), scenario.expected);
		}
	});
});

describe("Electron main packaged server port wiring", () => {
	it("passes the stable picked port to both the spawned server and the window origin", async () => {
		const preferred = await allocateFreePort();
		const spawnedPorts: (string | undefined)[] = [];
		const polledUrls: string[] = [];
		const loadedUrls: string[] = [];
		const exitCodes: number[] = [];
		const app = Object.assign(new EventEmitter(), {
			setName() {},
			getPath: () => "/fixture/LearnHarness",
			setPath() {},
			requestSingleInstanceLock: () => false,
			quit() {},
			exit(code = 0) { exitCodes.push(code); },
			whenReady: async () => {},
			isPackaged: false,
		});
		class FakeWindow extends EventEmitter {
			static getAllWindows() { return []; }
			webContents = Object.assign(new EventEmitter(), {
				id: 1,
				mainFrame: { url: "" },
				setWindowOpenHandler() {},
				send() {},
				getZoomFactor: () => 1,
				isDestroyed: () => false,
			});
			isDestroyed() { return false; }
			loadURL(url: string) { loadedUrls.push(url); }
			setBackgroundColor() {}
			setTitleBarOverlay() {}
		}
		const electron = {
			app,
			BrowserWindow: FakeWindow,
			nativeTheme: { themeSource: "system", shouldUseDarkColors: true, on() {} },
			ipcMain: Object.assign(new EventEmitter(), { handle() {} }),
			Menu: { buildFromTemplate() {}, setApplicationMenu() {} },
			session: {
				defaultSession: {
					resolveProxy: async () => "DIRECT",
					setPermissionRequestHandler() {},
					setPermissionCheckHandler() {},
					webRequest: { onBeforeSendHeaders() {} },
				},
			},
			shell: { openExternal() {} },
			dialog: {},
		};
		const child = Object.assign(new EventEmitter(), {
			stdout: new EventEmitter(),
			stderr: new EventEmitter(),
			connected: true,
			kill() {},
		});
		const context = {
			require: (id: string) => {
				if (id === "electron") return electron;
				if (id === "node:fs") return { existsSync: () => false, mkdirSync() {}, appendFileSync() {} };
				if (id === "node:child_process") {
					return {
						spawn(_bin: string, _args: string[], options: { env: Record<string, string> }) {
							spawnedPorts.push(options.env.PORT);
							return child;
						},
					};
				}
				if (id === "node:http") {
					return {
						get(
							url: string | URL,
							optionsOrCb: unknown,
							maybeCb?: (res: { statusCode: number; resume: () => void }) => void,
						) {
							const cb = typeof optionsOrCb === "function"
								? (optionsOrCb as (res: { statusCode: number; resume: () => void }) => void)
								: maybeCb;
							polledUrls.push(String(url));
							queueMicrotask(() => cb?.({ statusCode: 200, resume() {} }));
							return new EventEmitter();
						},
					};
				}
				if (id === "./outbound-proxy.cjs") {
					return { prepareOutboundProxy: async () => ({ env: {}, close() {} }) };
				}
				if (id === "./appearance-chrome.cjs") {
					return { ...mainRequire(id), readAppearance: () => ({ mode: "dark", background: "#141414" }) };
				}
				if (id === "./chatgpt.cjs") {
					return { createChatGPT: () => ({ pause() {}, resume() {}, close() {} }), fileStore: () => ({}) };
				}
				if (id === "./chatgpt-ipc.cjs") {
					return { ...mainRequire(id), attachChatGPTChild: () => ({ dispose() {} }) };
				}
				if (id === "./subscriptions.cjs") {
					return {
						createSubscriptions: () => ({ ready: Promise.resolve(), pause() {}, resume() {}, close() {} }),
						loadSubscriptionSDK: () => null,
					};
				}
				if (id === "./subscription-ipc.cjs") {
					return { ...mainRequire(id), attachSubscriptionChild: () => ({ dispose() {} }) };
				}
				return mainRequire(id);
			},
			process: Object.assign(new EventEmitter(), {
				platform: "linux",
				argv: [],
				execPath: "/fixture/electron",
				resourcesPath: "/fixture/resources",
				env: { LH_PORT: String(preferred) },
			}),
			__dirname: dirname(mainFile),
			AbortController,
			URL,
			fetch: globalThis.fetch,
			console: { log() {} },
			setTimeout,
			clearTimeout,
			setInterval: () => 0,
		};

		runInNewContext(mainSource, context, { filename: mainFile });
		await (runInNewContext("main()", context) as Promise<void>);

		assert.deepEqual(exitCodes, []);
		assert.deepEqual(spawnedPorts, [String(preferred)]);
		assert.deepEqual(polledUrls, [`http://127.0.0.1:${preferred}`]);
		assert.deepEqual(loadedUrls, [`http://127.0.0.1:${preferred}`]);
	});

	it("destroys incoming connections in freePort() so closing never hangs", async () => {
		let destroyedCount = 0;
		const app = Object.assign(new EventEmitter(), {
			setName() {},
			getPath: () => "/fixture/LearnHarness",
			setPath() {},
			requestSingleInstanceLock: () => false,
			quit() {},
			exit() {},
			whenReady: async () => {},
			isPackaged: false,
		});
		const electron = {
			app,
			BrowserWindow: class extends EventEmitter {},
			nativeTheme: { themeSource: "system", shouldUseDarkColors: true, on() {} },
			ipcMain: Object.assign(new EventEmitter(), { handle() {} }),
			Menu: { buildFromTemplate() {}, setApplicationMenu() {} },
			session: {
				defaultSession: {
					resolveProxy: async () => "DIRECT",
					setPermissionRequestHandler() {},
					setPermissionCheckHandler() {},
				},
			},
			shell: { openExternal() {} },
			dialog: {},
		};
		const context = {
			require: (id: string) => {
				if (id === "electron") return electron;
				if (id === "node:net") {
					return {
						createServer() {
							let activeConnections = 0;
							let pendingClose: (() => void) | null = null;
							const emitter = new EventEmitter();
							return Object.assign(emitter, {
								listen(_port: number, _host: string, cb: () => void) {
									activeConnections += 1;
									emitter.emit("connection", {
										destroy() {
											destroyedCount += 1;
											activeConnections -= 1;
											if (activeConnections === 0 && pendingClose) {
												const finish = pendingClose;
												pendingClose = null;
												queueMicrotask(finish);
											}
										},
									});
									queueMicrotask(cb);
								},
								address() { return { port: 49999 }; },
								close(cb?: () => void) {
									if (activeConnections === 0) queueMicrotask(() => cb?.());
									else pendingClose = cb ?? null;
								},
							});
						},
					};
				}
				return mainRequire(id);
			},
			process: Object.assign(new EventEmitter(), {
				platform: "linux",
				argv: [],
				execPath: "/fixture/electron",
				resourcesPath: "/fixture/resources",
				env: {},
			}),
			__dirname: dirname(mainFile),
			AbortController,
			URL,
			fetch: globalThis.fetch,
			console: { log() {} },
			setTimeout,
			clearTimeout,
			setInterval: () => 0,
		};

		runInNewContext(mainSource, context, { filename: mainFile });
		const port = await (runInNewContext("freePort()", context) as Promise<number>);
		assert.equal(port, 49999);
		assert.equal(destroyedCount, 1);
	});

	it("does not probe or pick a desktop port when LH_DEV_URL is set", async () => {
		let pickCalls = 0;
		const loadedUrls: string[] = [];
		const exitCodes: number[] = [];
		const app = Object.assign(new EventEmitter(), {
			setName() {},
			getPath: () => "/fixture/LearnHarness",
			setPath() {},
			requestSingleInstanceLock: () => false,
			quit() {},
			exit(code = 0) { exitCodes.push(code); },
			whenReady: async () => {},
			isPackaged: false,
		});
		class FakeWindow extends EventEmitter {
			static getAllWindows() { return []; }
			webContents = Object.assign(new EventEmitter(), {
				id: 1,
				mainFrame: { url: "" },
				setWindowOpenHandler() {},
				send() {},
				getZoomFactor: () => 1,
				isDestroyed: () => false,
			});
			isDestroyed() { return false; }
			loadURL(url: string) { loadedUrls.push(url); }
			setBackgroundColor() {}
			setTitleBarOverlay() {}
		}
		const electron = {
			app,
			BrowserWindow: FakeWindow,
			nativeTheme: { themeSource: "system", shouldUseDarkColors: true, on() {} },
			ipcMain: Object.assign(new EventEmitter(), { handle() {} }),
			Menu: { buildFromTemplate() {}, setApplicationMenu() {} },
			session: {
				defaultSession: {
					resolveProxy: async () => "DIRECT",
					setPermissionRequestHandler() {},
					setPermissionCheckHandler() {},
				},
			},
			shell: { openExternal() {} },
			dialog: {},
		};
		const context = {
			require: (id: string) => {
				if (id === "electron") return electron;
				if (id === "node:fs") return { existsSync: () => false, mkdirSync() {}, appendFileSync() {} };
				if (id === "./desktop-port.cjs") {
					return { pickDesktopPort: async () => { pickCalls++; return 43127; } };
				}
				if (id === "./outbound-proxy.cjs") {
					return { prepareOutboundProxy: async () => ({ env: {}, close() {} }) };
				}
				if (id === "./appearance-chrome.cjs") {
					return { ...mainRequire(id), readAppearance: () => ({ mode: "dark", background: "#141414" }) };
				}
				if (id === "./dev-server-readiness.cjs") {
					return { waitForDevServer: async () => {} };
				}
				return mainRequire(id);
			},
			process: Object.assign(new EventEmitter(), {
				platform: "linux",
				argv: [],
				execPath: "/fixture/electron",
				resourcesPath: "/fixture/resources",
				env: { LH_DEV_URL: "http://localhost:3000" },
			}),
			__dirname: dirname(mainFile),
			AbortController,
			URL,
			fetch: globalThis.fetch,
			console: { log() {} },
			setTimeout,
			clearTimeout,
			setInterval: () => 0,
		};

		runInNewContext(mainSource, context, { filename: mainFile });
		await (runInNewContext("main()", context) as Promise<void>);

		assert.deepEqual(exitCodes, []);
		assert.equal(pickCalls, 0);
		assert.deepEqual(loadedUrls, ["http://localhost:3000"]);
	});
});
