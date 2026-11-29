const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The sidebar's compact "when": "now", "5m", "3h", "2d", then "Oct 8"
 *  (with the year only when it differs from now's). Pure, for tests. */
export function shortAgo(iso: string, now = new Date()): string {
	const then = new Date(iso);
	const ms = now.getTime() - then.getTime();
	if (ms < 60_000) return "now";
	const min = Math.floor(ms / 60_000);
	if (min < 60) return `${min}m`;
	const h = Math.floor(min / 60);
	if (h < 24) return `${h}h`;
	const d = Math.floor(h / 24);
	if (d < 7) return `${d}d`;
	const label = `${MONTHS[then.getMonth()]} ${then.getDate()}`;
	return then.getFullYear() === now.getFullYear() ? label : `${label}, ${then.getFullYear()}`;
}
