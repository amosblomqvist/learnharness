import { act } from "react";
import { setTimeout as pause } from "node:timers/promises";

/** Let the real packaged Lucide chunk resolve through React's effects. */
export async function waitForPluginIcon(find: () => Element | null | undefined) {
	for (let i = 0; i < 100; i++) {
		const icon = find();
		if (icon) return icon;
		await act(() => pause(10));
	}
	return find();
}
