const DURATION = 120;
const EASING = "cubic-bezier(0.2, 0.8, 0.2, 1)";
const EPSILON = 1;

// An !important inline height overrides WAAPI without cancelling it.
export function naturalDockHeight(shell: HTMLElement) {
	const value = shell.style.getPropertyValue("height");
	const priority = shell.style.getPropertyPriority("height");
	try {
		shell.style.setProperty("height", "auto", "important");
		return shell.getBoundingClientRect().height;
	} finally {
		if (value) shell.style.setProperty("height", value, priority);
		else shell.style.removeProperty("height");
	}
}

export function createDockMorph() {
	let previous: { shell: HTMLElement; key: string; height: number } | null = null;
	let owned: {
		shell: HTMLElement; key: string; animation: Animation; opening: boolean;
		target: number; duration: number;
	} | null = null;
	const live = (animation: Animation) => animation.playState !== "finished" && animation.playState !== "idle";
	const cancel = () => {
		owned?.animation.cancel();
		owned = null;
	};
	return {
		// First appearance is instant; same-key changes (typing) never animate.
		layout(shell: HTMLElement, key: string, opening: boolean, onNaturalLayout: () => void) {
			if (previous?.shell === shell && previous.key === key) {
				if (owned && live(owned.animation)) return;
				previous.height = shell.getBoundingClientRect().height;
				onNaturalLayout();
				return;
			}
			cancel();
			const height = shell.getBoundingClientRect().height;
			onNaturalLayout();
			if (previous?.shell === shell && Math.abs(previous.height - height) > EPSILON) {
				const animation = shell.animate([
					{ height: `${previous.height}px` }, { height: `${height}px` },
				], { duration: DURATION, easing: EASING });
				owned = { shell, key, animation, opening, target: height, duration: DURATION };
			}
			previous = { shell, key, height };
		},
		// Only an already-running opening may change its target.
		retarget(key: string) {
			const active = owned;
			if (!active || active.key !== key || !active.opening || !live(active.animation)) return;
			const effect = active.animation.effect as KeyframeEffect | null;
			if (!effect) return;
			// Read before naturalDockHeight bypasses WAAPI.
			const visible = active.shell.getBoundingClientRect().height;
			// Keep the original document-timeline completion, not wall time.
			// A pending start has a null currentTime: nothing has elapsed yet.
			const currentTime = active.animation.currentTime;
			const remaining = active.duration - (typeof currentTime === "number" ? currentTime : 0);
			if (remaining <= 0) return;
			const target = naturalDockHeight(active.shell);
			if (Math.abs(target - active.target) <= EPSILON || !live(active.animation)) return;
			// Reset before shortening duration, or a late retarget could finish the effect early.
			active.animation.currentTime = 0;
			effect.setKeyframes([{ height: `${visible}px` }, { height: `${target}px` }]);
			effect.updateTiming({ duration: remaining });
			active.duration = remaining;
			active.target = target;
			if (previous?.key === key) previous.height = target;
		},
		// Also runs on Activity hide; reconnecting must not replay a stale transition.
		dispose() {
			cancel();
			previous = null;
		},
	};
}

// Animates from the width last painted: widths replaced before any paint never animate.
export function createDockWidthMorph() {
	let painted: { el: HTMLElement; width: number } | null = null;
	let pending: { el: HTMLElement; width: number } | null = null;
	let frame = 0;
	let running: Animation | null = null;
	const live = () => !!running && running.playState !== "finished" && running.playState !== "idle";
	return {
		layout(el: HTMLElement, width: number, onFinish: () => void) {
			const from = live() ? Number.parseFloat(getComputedStyle(el).maxWidth) : painted?.el === el ? painted.width : NaN;
			const changed = pending?.el !== el || Math.abs(pending.width - width) > EPSILON;
			pending = { el, width };
			if (!frame) {
				frame = requestAnimationFrame(() => { frame = 0; painted = pending; });
			}
			if (!changed) return;
			running?.cancel();
			running = null;
			if (!Number.isFinite(from) || Math.abs(from - width) <= EPSILON) return;
			const animation = el.animate([{ maxWidth: `${from}px` }, { maxWidth: `${width}px` }], { duration: DURATION, easing: EASING });
			running = animation;
			animation.finished.then(() => { if (running === animation) { running = null; onFinish(); } }, () => {});
		},
		/** While true, block heights are not settled. */
		animating: live,
		dispose() {
			running?.cancel();
			running = null;
			if (frame) cancelAnimationFrame(frame);
			frame = 0;
			painted = pending = null;
		},
	};
}
