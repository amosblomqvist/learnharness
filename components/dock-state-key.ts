// A change in this key morphs the dock's height; an unchanged key only measures.
// The expanded term must apply to every docked mode, practice included.
export function dockStateKey(mode: string, docked: boolean, expanded: boolean): string {
	return docked ? `${mode}:${expanded}` : `${mode}:-`;
}
