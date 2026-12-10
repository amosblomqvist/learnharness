// The legacy sidebar request has no argument and retains its physical-pixel
// floor. A companion request instead supplies a minimum viewport in renderer
// CSS pixels, so the desktop owns conversion to native bounds and the cap.
function expansionWidth(currentWidth, minimumCssWidth, zoomFactor, workAreaWidth, sidebarThreshold) {
	if (minimumCssWidth === undefined) return Math.max(currentWidth, sidebarThreshold);
	if (typeof minimumCssWidth !== "number" || !Number.isFinite(minimumCssWidth) || minimumCssWidth <= 0 || !Number.isFinite(zoomFactor) || zoomFactor <= 0 || !Number.isFinite(workAreaWidth) || workAreaWidth <= 0) return currentWidth;
	return Math.max(currentWidth, Math.min(Math.ceil(minimumCssWidth * zoomFactor), Math.floor(workAreaWidth)));
}
const { trustedSender } = require("./chatgpt-ipc.cjs");
function expandAppWindow(event, minimumCssWidth, { BrowserWindow, screen, trustedAppWindows, origin, sidebarThreshold }) {
	const win = BrowserWindow.fromWebContents(event.sender);
	if (!win || !trustedAppWindows.has(win) || !trustedSender(event, origin, BrowserWindow)) return;
	const bounds = win.getBounds();
	const { x, y, width, height } = bounds;
	// The legacy request needs no screen/zoom lookup.
	const target = minimumCssWidth === undefined ? expansionWidth(width, undefined, 1, 0, sidebarThreshold)
		: expansionWidth(width, minimumCssWidth, win.webContents.getZoomFactor(), screen.getDisplayMatching(bounds).workArea.width, sidebarThreshold);
	if (width < target) win.setBounds({ x, y, width: target, height });
}
module.exports = { expansionWidth, expandAppWindow };
