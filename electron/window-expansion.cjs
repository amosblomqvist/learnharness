// The legacy sidebar request has no argument and retains its physical-pixel
// floor. A companion request instead supplies a minimum viewport in renderer
// CSS pixels, so the desktop owns conversion to native bounds and the cap.
function expansionWidth(currentWidth, minimumCssWidth, zoomFactor, workAreaWidth, sidebarThreshold, contentWidth = currentWidth) {
	if (minimumCssWidth === undefined) return Math.max(currentWidth, sidebarThreshold);
	if (typeof minimumCssWidth !== "number" || !Number.isFinite(minimumCssWidth) || minimumCssWidth <= 0 || !Number.isFinite(zoomFactor) || zoomFactor <= 0 || !Number.isFinite(workAreaWidth) || workAreaWidth <= 0) return currentWidth;
	// A BrowserWindow's outer bounds can include native frame insets; the
	// renderer requested a viewport, not an outer window. Keep the measured
	// inset in native DIP before clamping to the actual display work area.
	const inset = Number.isFinite(contentWidth) && contentWidth > 0 ? Math.max(0, currentWidth - contentWidth) : 0;
	return Math.max(currentWidth, Math.min(Math.ceil(minimumCssWidth * zoomFactor + inset), Math.floor(workAreaWidth)));
}
const { trustedSender } = require("./chatgpt-ipc.cjs");
function expandAppWindow(event, minimumCssWidth, { BrowserWindow, screen, trustedAppWindows, origin, sidebarThreshold }) {
	const win = BrowserWindow.fromWebContents(event.sender);
	if (!win || !trustedAppWindows.has(win) || !trustedSender(event, origin, BrowserWindow)) return;
	const bounds = win.getBounds();
	const { x, y, width, height } = bounds;
	// The legacy request needs no screen/zoom lookup.
	let target;
	if (minimumCssWidth === undefined) target = expansionWidth(width, undefined, 1, 0, sidebarThreshold);
	else {
		const workArea = screen.getDisplayMatching(bounds).workArea;
		// The window grows right, so only the space right of it counts; the
		// sidebar threshold and Math.max still prevent any shrinking.
		const availableWidth = Math.min(workArea.width, (workArea.x ?? 0) + workArea.width - x);
		target = expansionWidth(width, minimumCssWidth, win.webContents.getZoomFactor(), availableWidth, sidebarThreshold, win.getContentBounds().width);
	}
	if (width < target) win.setBounds({ x, y, width: target, height });
}
module.exports = { expansionWidth, expandAppWindow };
