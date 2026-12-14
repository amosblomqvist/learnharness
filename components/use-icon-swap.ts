import { useState } from "react";

/** True once `state` has changed since mount. Gates `lh-icon-swap` on a
 *  state-keyed icon so the icon present on mount never plays the swap, while
 *  every later change remounts it (new key) and replays it. */
export function useIconSwap(state: unknown): boolean {
	const [track, setTrack] = useState({ state, swapped: false });
	if (track.state !== state) setTrack({ state, swapped: true });
	return track.swapped;
}
