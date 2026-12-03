/** Models copying a value from context pick up surrounding whitespace, colons,
 * quotes and backticks (`":value"`). Use only for membership comparisons, never
 * on free text, and keep validation, display and grading using it alike. */
export function stripModelValueDebris(value: string): string {
	return value.replace(/^[\s:."'`]+/, "").replace(/[\s:."'`]+$/, "");
}
