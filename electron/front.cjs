"use strict";
/** The app origin (electron/main.cjs). It serves the SPA from disk at once
 *  (shell.mjs: the server's own SPA handler, first-paint theme included) and
 *  forwards /api to the server child, so the window loads while the server boots. */
const http = require("node:http");
const { pipeline } = require("node:stream");

/** The preferred port. The page origin includes the port, and Chromium keys
 *  localStorage, the HTTP cache and the V8 code cache by origin: a new port
 *  every launch loses saved settings (#186) and every cache. */
const FRONT_PORT = 43127;

// Hop-by-hop headers describe one connection, never the forwarded message.
const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade"]);
const endToEnd = (headers) => Object.fromEntries(Object.entries(headers).filter(([name]) => !HOP_BY_HOP.has(name)));

/** /api goes to the server child unchanged (Host, the desktop secret header,
 *  bodies and SSE streams), waiting while the child still boots. */
function forwardToServer(req, res, serverPort, apiHeaders = (headers) => headers) {
	// Created before the wait: a window that gives up while the child boots never opens an upstream request.
	const abort = new AbortController();
	res.once("close", () => {
		if (!res.writableFinished) abort.abort();
	});
	serverPort.then(
		(port) => {
			if (abort.signal.aborted) return;
			const upstream = http.request(
				{
					host: "127.0.0.1",
					port,
					method: req.method,
					path: req.url,
					headers: apiHeaders(endToEnd(req.headers), req),
					signal: abort.signal,
				},
				(reply) => {
					res.writeHead(reply.statusCode, reply.statusMessage, endToEnd(reply.headers));
					res.flushHeaders(); // an event stream opens before its first event
					pipeline(reply, res, () => {}); // an upstream that dies mid-body destroys res: the client sees an error, not a clean end
				},
			);
			upstream.on("error", () => {
				if (res.headersSent || res.destroyed) res.destroy();
				else res.writeHead(502).end();
			});
			req.pipe(upstream);
		},
		() => {
			if (!res.destroyed) res.writeHead(503).end();
		},
	);
}

/** Resolves the listening server. A busy or forbidden preferred port falls
 *  back to a random one. A child that never reports its port within
 *  portTimeoutMs gets every /api request answered 503. `apiHeaders` lets a
 *  shell without per-request header hooks (the native macOS shell, which
 *  uses WKWebView) attach the desktop capability here instead. */
function startFront({ serveSpa, serverPort, log, port = FRONT_PORT, portTimeoutMs = 30_000, apiHeaders }) {
	let timer;
	const timeout = new Promise((_, reject) => {
		timer = setTimeout(() => reject(new Error(`no port reported within ${portTimeoutMs / 1000} s`)), portTimeoutMs);
	});
	const ready = Promise.race([serverPort, timeout]).finally(() => clearTimeout(timer));
	ready.catch((err) => log(`server unavailable: ${err?.message ?? err}`));
	const front = http.createServer((req, res) => {
		const pathname = req.url.split("?")[0];
		if (pathname === "/api" || pathname.startsWith("/api/")) forwardToServer(req, res, ready, apiHeaders);
		else
			serveSpa.then(
				(serve) => serve(req, res),
				(err) => {
					log(`shell failed: ${err?.stack ?? err}`);
					res.writeHead(500).end();
				},
			);
	});
	return new Promise((resolve, reject) => {
		front.on("error", (err) => {
			if (!port || (err.code !== "EADDRINUSE" && err.code !== "EACCES")) return reject(err);
			log(`port ${port} unavailable (${err.code}) — using a random port`);
			front.listen((port = 0), "127.0.0.1");
		});
		front.once("listening", () => resolve(front));
		front.listen(port, "127.0.0.1");
	});
}

module.exports = { startFront, FRONT_PORT };
