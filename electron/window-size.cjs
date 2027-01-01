// A window that covers the whole display looks fullscreen to tiling window
// managers, which then float it. Leave a margin on displays too small for the
// default size. Wayland does not say which display the window will open on, so
// fit the smallest one.
function initialWindowSize(displays) {
	const fit = (size, side) => Math.min(size, ...displays.map(({ workArea }) => Math.floor(workArea[side] * .9)));
	return { width: fit(1440, "width"), height: fit(900, "height") };
}
module.exports = { initialWindowSize };
