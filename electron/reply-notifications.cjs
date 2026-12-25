const { trustedSender } = require("./chatgpt-ipc.cjs");

/** Show fixed-text reply notifications from trusted app windows. */
function registerReplyNotifications({ ipcMain, BrowserWindow, Notification, trustedAppWindows, origin, reopenWindow, log }) {
	const active = new Map();
	ipcMain.on("lh:reply-notification:show", (event, chatId, outcome) => {
		const sender = BrowserWindow.fromWebContents(event.sender);
		if (!trustedAppWindows.has(sender) || !trustedSender(event, origin, BrowserWindow)) return;
		if (typeof chatId !== "string" || !chatId.length || chatId.length > 256 || !chatId.isWellFormed()) return;
		if ((outcome !== "completed" && outcome !== "failed") || !Notification?.isSupported()) return;

		const body = outcome === "completed" ? "Your reply is ready." : "A reply couldn't be completed.";
		const notification = new Notification({ title: "LearnHarness", body });
		const previous = active.get(chatId);
		active.set(chatId, notification);
		previous?.close();

		const release = () => {
			if (active.get(chatId) === notification) active.delete(chatId);
		};
		notification.once("close", release);
		notification.once("failed", (_event, error) => {
			release();
			log(`reply notification failed: ${error}`);
		});
		notification.once("click", () => {
			release();
			const win = !sender.isDestroyed() ? sender : BrowserWindow.getAllWindows().find(window => trustedAppWindows.has(window) && !window.isDestroyed());
			if (!win) {
				reopenWindow(new URL(`/chat/${encodeURIComponent(chatId)}`, origin).href);
				return;
			}
			if (win.isMinimized()) win.restore();
			win.show();
			win.focus();
			win.webContents.send("lh:reply-notification:open", chatId);
		});
		notification.show();
	});
}

module.exports = { registerReplyNotifications };
