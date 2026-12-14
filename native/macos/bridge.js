/*
 * window.lh for the native macOS shell — the WKWebView twin of
 * electron/preload.cjs. Same names, same shapes, same promise semantics.
 * Injected at document start into the main frame only; every call goes to
 * the "lh" WKScriptMessageHandlerWithReply in native/macos/main.m, which
 * checks the sender (main frame, exact app origin) before acting.
 *
 * Two Electron-only renderer features have native stand-ins here:
 *   - getPathForFile(file): WebKit gives no paths. The shell reports the
 *     paths of files it handed to the page (open panel, drag and drop) before
 *     the page sees them; this looks a File up by name and size.
 *   - -webkit-app-region: drag is Chromium-only. A mousedown on an .lh-drag
 *     band (not on a control) asks the shell to drag the window.
 */
(() => {
	if (window.lh || !window.webkit?.messageHandlers?.lh) return;
	const handler = window.webkit.messageHandlers.lh;
	const call = (type, payload) => handler.postMessage({ type, payload: payload === undefined ? null : payload });
	const post = (type, payload) => {
		call(type, payload).catch(() => {});
	};

	const listeners = new Map();
	const on = (channel, cb) => {
		if (!listeners.has(channel)) listeners.set(channel, new Set());
		listeners.get(channel).add(cb);
		return () => listeners.get(channel)?.delete(cb);
	};

	let openSettingsListener = null;
	let pendingOpenSettings = null;
	on("lh:open-settings", (section) => {
		if (openSettingsListener) openSettingsListener(section);
		else pendingOpenSettings = section;
	});

	// name → [{ path, size, dir }], newest last.
	const knownFiles = new Map();
	Object.defineProperty(window, "__lhNative", {
		value: Object.freeze({
			emit(channel, value) {
				for (const cb of [...(listeners.get(channel) ?? [])]) {
					try {
						cb(value);
					} catch (err) {
						console.error(err);
					}
				}
			},
			files(list) {
				for (const entry of Array.isArray(list) ? list : []) {
					if (!entry || typeof entry.path !== "string" || typeof entry.name !== "string") continue;
					const bucket = knownFiles.get(entry.name) ?? [];
					bucket.push({ path: entry.path, size: Number(entry.size) || 0, dir: !!entry.dir });
					if (bucket.length > 20) bucket.shift();
					knownFiles.set(entry.name, bucket);
				}
			},
		}),
	});

	function getPathForFile(file) {
		if (!(file instanceof File)) return "";
		const bucket = knownFiles.get(file.name);
		if (!bucket?.length) return "";
		for (let i = bucket.length - 1; i >= 0; i--) if (bucket[i].dir || bucket[i].size === file.size) return bucket[i].path;
		return bucket.length === 1 ? bucket[0].path : "";
	}

	const control = (type) => (command) => call(type, command);
	const chatgpt = control("chatgpt");
	const subscriptions = control("subscriptions");

	const lh = {
		platform: "darwin",
		shell: "native",
		takeStartupMessage: () => call("startup-message:take"),
		dismissStartupMessage: (id) => call("startup-message:dismiss", id),
		getPathForFile,
		chooseAttachmentFolder: () => call("attachment:pick", "folder"),
		...(__LH_WEB_SUBSCRIPTIONS__
			? {
					subscriptionTransport: "web",
					openSubscriptionBrowser: (action) => call("subscriptions:web-browser", action),
				}
			: {}),
		chatgpt: {
			status: () => chatgpt({ op: "status" }),
			login: (id) => chatgpt({ op: "login", id }),
			cancel: () => chatgpt({ op: "cancel" }),
			select: (id) => chatgpt({ op: "select", id }),
			disconnect: (id) => chatgpt({ op: "disconnect", id }),
			logout: (id) => chatgpt({ op: "logout", id }),
			consent: (enabled) => chatgpt({ op: "consent", enabled }),
			onChange: (cb) => on("lh:chatgpt:changed", () => cb()),
		},
		subscriptions: {
			status: () => subscriptions({ op: "status" }),
			login: (providerId, enabled) => subscriptions({ op: "login", providerId, enabled }),
			cancel: (providerId) => subscriptions({ op: "cancel", providerId }),
			respond: (providerId, attemptId, promptId, value) => subscriptions({ op: "respond", providerId, attemptId, promptId, value }),
			open: (providerId, attemptId, actionId) => subscriptions({ op: "open", providerId, attemptId, actionId }),
			retry: (providerId) => subscriptions({ op: "retry", providerId }),
			disconnect: (providerId) => subscriptions({ op: "disconnect", providerId }),
			consent: (providerId, enabled) => subscriptions({ op: "consent", providerId, enabled }),
			onChange: (cb) => on("lh:subscriptions:changed", () => cb()),
		},
		expandWindow: () => post("expand-window"),
		setAppearance: (a) => post("appearance", a && typeof a === "object" ? { mode: a.mode, background: a.background } : null),
		onZoom: (cb) => on("lh:zoom", (factor) => cb(factor)),
		getZoom: () => call("zoom:get"),
		onUpdateStatus: (cb) => on("lh:update-status", (status) => cb(status)),
		installUpdate: () => post("update-install"),
		getUpdateState: () => call("update:get"),
		checkForUpdates: () => call("update:check").then(() => undefined),
		onOpenSettings: (cb) => {
			openSettingsListener = cb;
			if (pendingOpenSettings !== null) {
				const section = pendingOpenSettings;
				pendingOpenSettings = null;
				cb(section);
			}
			return () => {
				if (openSettingsListener === cb) openSettingsListener = null;
			};
		},
	};
	Object.defineProperty(window, "lh", { value: Object.freeze(lh), enumerable: true });

	// Window drag from the app's own header bands (.lh-drag), skipping controls.
	const CONTROLS = "button, input, textarea, select, a, summary, [contenteditable], .lh-no-drag";
	window.addEventListener(
		"mousedown",
		(event) => {
			if (event.button !== 0 || !document.documentElement.classList.contains("lh-electron")) return;
			const target = event.target instanceof Element ? event.target : null;
			const band = target?.closest(".lh-drag");
			if (!band) return;
			const control = target.closest(CONTROLS);
			if (control && band.contains(control)) return;
			if (control && control.contains(band)) return;
			event.preventDefault();
			post(event.detail >= 2 ? "window-dblclick" : "window-drag");
		},
		true,
	);
})();
