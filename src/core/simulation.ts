import { Type, type Static } from "typebox";
import { Value } from "typebox/value";

const text = Type.String({ minLength: 1, maxLength: 80, pattern: "\\S" });
const key = Type.String({ pattern: "^[a-zA-Z][a-zA-Z0-9_]{0,39}$" });
const number = Type.Number({ minimum: -1e12, maximum: 1e12 });
const mode = Type.Union([Type.Literal("Explain"), Type.Literal("Practice"), Type.Literal("Test")]);
const control = Type.Object(
	{
		id: key,
		label: text,
		unit: Type.String({ maxLength: 24 }),
		min: number,
		max: number,
		step: number,
		initial: number,
	},
	{ additionalProperties: false },
);
const model = Type.Object(
	{
		id: key,
		title: text,
		goal: Type.String({ minLength: 1, maxLength: 600 }),
		controls: Type.Array(control, { minItems: 1, maxItems: 10 }),
		columns: Type.Array(text, { minItems: 2, maxItems: 7, uniqueItems: true }),
		code: Type.String({ minLength: 1, maxLength: 16000 }),
	},
	{ additionalProperties: false },
);
export const simulationInput = Type.Object(
	{
		action: Type.Union([Type.Literal("open"), Type.Literal("suggest"), Type.Literal("edit"), Type.Literal("hint")]),
		summary: Type.String({ minLength: 1, maxLength: 300 }),
		revision: Type.Optional(text),
		mode: Type.Optional(mode),
		model: Type.Optional(model),
	},
	{ additionalProperties: false },
);

const values = Type.Array(number, { maxItems: 10 });
const result = Type.Object(
	{
		run: Type.Integer({ minimum: 1 }),
		title: text,
		controls: Type.Array(Type.String({ maxLength: 110 }), { maxItems: 10 }),
		values,
		columns: Type.Array(text, { maxItems: 7 }),
		last: values,
	},
	{ additionalProperties: false },
);
const snapshot = Type.Object(
	{
		revision: text,
		mode,
		model,
		values,
		recent: Type.Array(result, { maxItems: 5 }),
		error: Type.Optional(Type.String({ maxLength: 300 })),
	},
	{ additionalProperties: false },
);

export type SimulationInput = Static<typeof simulationInput>;
export type SimulationModel = Static<typeof model>;
export type SimulationSnapshot = Static<typeof snapshot>;
export type Control = Static<typeof control>;
export type SimulationResult = Static<typeof result>;

export function fits(c: Control, v: number) {
	const steps = (v - c.min) / c.step;
	return v >= c.min && v <= c.max && Math.abs(steps - Math.round(steps)) < 1e-6;
}
export function validModel(m: unknown): m is SimulationModel {
	return (
		Value.Check(model, m) &&
		new Set(m.controls.map((c) => c.id)).size === m.controls.length &&
		m.controls.every(
			(c) => c.max > c.min && c.step > 0 && c.step <= c.max - c.min && (c.max - c.min) / c.step <= 1e7 && fits(c, c.initial),
		)
	);
}
export function isSimulationInput(v: unknown): v is SimulationInput {
	if (!Value.Check(simulationInput, v)) return false;
	if (v.action === "hint") return !!v.revision && !v.model;
	return validModel(v.model) && (v.action !== "edit" || !!v.revision);
}
export function isSimulationSnapshot(v: unknown): v is SimulationSnapshot {
	return (
		Value.Check(snapshot, v) &&
		validModel(v.model) &&
		v.values.length === v.model.controls.length &&
		v.model.controls.every((c, i) => fits(c, v.values[i]!))
	);
}

// Stable control IDs carry meaning only within a single simulation and unit.
export function migrateSimulation(previous: SimulationSnapshot | undefined, next: SimulationModel) {
	const resets: string[] = [];
	const settings = next.controls.map((c) => c.initial);
	previous?.model.controls.forEach((c, i) => {
		const j = next.controls.findIndex((n) => n.id === c.id);
		const value = previous.values[i]!;
		const dest = next.controls[j];
		if (previous.model.id === next.id && dest && dest.unit === c.unit && fits(dest, value)) settings[j] = value;
		else
			resets.push(
				[c.label, value, c.unit].join(" ").trim() + " → " + (dest ? [dest.initial, dest.unit].join(" ").trim() : "removed"),
			);
	});
	return { settings, resets };
}

// Draw only these numeric primitives. The renderer never accepts generated DOM, URLs or markup.
export type Mark =
	| ["line" | "rect", number, number, number, number, number]
	| ["circle", number, number, number, number]
	| ["text", number, number, string, number];
export type SimulationOutput = { rows: number[][]; frames?: Mark[][] };
function validMark(item: unknown): item is Mark {
	if (!Array.isArray(item)) return false;
	const [kind, ...args] = item;
	const color = args.pop();
	if (!Number.isInteger(color) || color < 0 || color > 5) return false;
	if (kind === "text") {
		const label = args.pop();
		if (typeof label !== "string" || label.length > 100 || args.length !== 2) return false;
	} else if (kind === "circle") {
		if (args.length !== 3 || args[2] < 0) return false;
	} else if ((kind !== "rect" && kind !== "line") || args.length !== 4 || (kind === "rect" && (args[2] < 0 || args[3] < 0)))
		return false;
	return args.every((n) => Number.isFinite(n) && Math.abs(n) <= 10000);
}
export function parseSimulationOutput(raw: unknown, columns: number): SimulationOutput {
	if (typeof raw !== "string" || raw.length > 2000000) throw Error("Return a JSON result under 2 MB.");
	const { rows, frames } = JSON.parse(raw) ?? {};
	if (
		!Array.isArray(rows) ||
		rows.length < 2 ||
		rows.length > 600 ||
		!rows.every(
			(row, i) =>
				Array.isArray(row) &&
				row.length === columns &&
				row.every((n) => Number.isFinite(n) && Math.abs(n) <= 1e12) &&
				(!i || row[0] > rows[i - 1][0]),
		)
	)
		throw Error("Return 2–600 numeric rows matching the columns with strictly increasing first values.");
	if (frames !== undefined) {
		if (!Array.isArray(frames) || frames.length !== rows.length) throw Error("Return one frame per row.");
		for (const [i, frame] of frames.entries()) {
			if (!Array.isArray(frame) || frame.length > 100)
				throw Error("Frame " + i + " must contain at most 100 marks. Scale or group objects.");
			const bad = frame.findIndex((m) => !validMark(m));
			if (bad !== -1)
				throw Error(
					"Frame " + i + ", mark " + bad + " is invalid. Check coordinates, sizes, label length and color (integer 0–5).",
				);
		}
	}
	return { rows, frames };
}
