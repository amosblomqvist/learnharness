// Insert text into the focused element of the first page target over the
// Chrome DevTools Protocol (Electron runs only; WebKit gets accessibility
// set-value). Page-level input: no OS keyboard events.
// Usage: node cdp-insert.mjs <port> <text>
const [port, text] = process.argv.slice(2);
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = targets.find((t) => t.type === "page");
if (!page) {
	console.error("no page target");
	process.exit(1);
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
	ws.onopen = resolve;
	ws.onerror = reject;
});
ws.send(JSON.stringify({ id: 1, method: "Input.insertText", params: { text } }));
await new Promise((resolve) => {
	ws.onmessage = (m) => {
		if (JSON.parse(m.data).id === 1) resolve();
	};
});
ws.close();
console.log("inserted");
