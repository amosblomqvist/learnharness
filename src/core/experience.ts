import { Type, type Static } from "typebox";
import { Value } from "typebox/value";

const label = Type.String({ minLength: 1, maxLength: 100, pattern: "\\S" });
const mode = Type.Union([Type.Literal("Explain"), Type.Literal("Practice"), Type.Literal("Test")]);
const data = Type.String({ maxLength: 24000 });
export const experienceDefinition = Type.Object(
	{
		id: label,
		title: label,
		html: Type.String({ minLength: 1, maxLength: 64000 }),
		initial: data,
	},
	{ additionalProperties: false },
);
const snapshot = Type.Object(
	{
		definition: experienceDefinition,
		state: data,
		mode,
		revision: label,
		error: Type.Optional(Type.String({ maxLength: 300 })),
	},
	{ additionalProperties: false },
);
export const experienceCommand = Type.Object(
	{
		action: Type.Union([Type.Literal("open"), Type.Literal("suggest"), Type.Literal("edit"), Type.Literal("hint")]),
		preview: Type.Optional(label),
		revision: Type.Optional(label),
		summary: Type.String({ minLength: 1, maxLength: 300 }),
		mode: Type.Optional(mode),
	},
	{ additionalProperties: false },
);
const delivery = Type.Object(
	{ ...experienceCommand.properties, definition: Type.Optional(experienceDefinition) },
	{ additionalProperties: false },
);
export type ExperienceSnapshot = Static<typeof snapshot>;
export type ExperienceDelivery = Static<typeof delivery>;
export type ExperienceDefinition = Static<typeof experienceDefinition>;

export function validExperienceState(value: unknown): value is string {
	if (typeof value !== "string" || value.length > 24000) return false;
	try {
		const parsed = JSON.parse(value);
		return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed);
	} catch {
		return false;
	}
}
export function isExperienceSnapshot(value: unknown): value is ExperienceSnapshot {
	return Value.Check(snapshot, value) && validExperienceState(value.state) && validExperienceState(value.definition.initial);
}
export function isExperienceDelivery(value: unknown): value is ExperienceDelivery {
	return (
		Value.Check(delivery, value) &&
		(value.action === "hint"
			? !!value.revision && !value.definition
			: !!value.definition &&
				validExperienceState(value.definition.initial) &&
				(value.action !== "edit" || !!value.revision))
	);
}

export function migrateExperience(previous: ExperienceSnapshot | undefined, definition: ExperienceDefinition) {
	const defaults = JSON.parse(definition.initial);
	const resets: string[] = [];
	if (previous) {
		const old = JSON.parse(previous.state);
		for (const key of Object.keys(old)) {
			const value = old[key],
				initial = defaults[key];
			if (
				previous.definition.id === definition.id &&
				Object.hasOwn(defaults, key) &&
				typeof value === typeof initial &&
				Array.isArray(value) === Array.isArray(initial) &&
				(value === null) === (initial === null)
			)
				defaults[key] = value;
			else resets.push(key);
		}
		if (previous.definition.id !== definition.id && !resets.length) resets.push(previous.definition.title);
	}
	const state = JSON.stringify(defaults);
	if (!validExperienceState(state)) return { state: definition.initial, resets: ["All settings"] };
	return { state, resets };
}
