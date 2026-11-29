/** The lesson message box's placeholder: a message when idle; while the
 *  teacher is writing, typing steers the running turn. */
export function composerPlaceholder(busy: boolean): string {
	return busy ? "Steer this turn" : "Message the teacher";
}
