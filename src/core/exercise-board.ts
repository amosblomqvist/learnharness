import { Type, type Static } from "typebox";
import { Value } from "typebox/value";

const name = Type.String({ minLength: 1, maxLength: 60, pattern: "\\S" });
const label = Type.String({ minLength: 1, maxLength: 180, pattern: "\\S" });
const kinds = Type.Array(name, { minItems: 1, maxItems: 20, uniqueItems: true });
const coordinate = Type.Integer({ minimum: 0, maximum: 4000 });
const node = Type.Object({ id: name, kind: name, label, x: coordinate, y: coordinate }, { additionalProperties: false });
const edge = Type.Object({ from: name, to: name, kind: name }, { additionalProperties: false });
const graph = Type.Object(
	{
		nodes: Type.Array(node, { maxItems: 60 }),
		edges: Type.Array(edge, { maxItems: 120 }),
	},
	{ additionalProperties: false },
);
const rule = Type.Object(
	{
		label,
		fromKind: name,
		toKind: name,
		viaKind: Type.Optional(name),
		edgeKind: Type.Optional(name),
	},
	{ additionalProperties: false },
);
const mode = Type.Union([Type.Literal("Explain"), Type.Literal("Practice"), Type.Literal("Test")]);
const scenario = Type.Object(
	{
		title: name,
		goal: Type.String({ minLength: 1, maxLength: 600, pattern: "\\S" }),
		nodeKinds: kinds,
		edgeKinds: kinds,
		checks: Type.Array(rule, { maxItems: 10 }),
		graph,
	},
	{ additionalProperties: false },
);
export const boardInput = Type.Object(
	{
		action: Type.Union([Type.Literal("suggest"), Type.Literal("open"), Type.Literal("edit"), Type.Literal("hint")]),
		revision: Type.Optional(name),
		mode: Type.Optional(mode),
		scenario: Type.Optional(scenario),
		graph: Type.Optional(graph),
		summary: label,
	},
	{ additionalProperties: false },
);
const snapshot = Type.Object(
	{
		revision: name,
		mode,
		scenario,
		selected: Type.Optional(name),
	},
	{ additionalProperties: false },
);

export type BoardInput = Static<typeof boardInput>;
export type BoardSnapshot = Static<typeof snapshot>;
export type BoardGraph = Static<typeof graph>;
export type BoardScenario = Static<typeof scenario>;
export type BoardMode = BoardSnapshot["mode"];

export function validGraph(s: BoardScenario, g: BoardGraph) {
	const ids = new Set(g.nodes.map((n) => n.id));
	return (
		ids.size === g.nodes.length &&
		g.nodes.every((n) => s.nodeKinds.includes(n.kind)) &&
		g.edges.every((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to && s.edgeKinds.includes(e.kind)) &&
		new Set(g.edges.map((e) => JSON.stringify([e.from, e.to, e.kind]))).size === g.edges.length
	);
}

export function validScenario(s: unknown): s is BoardScenario {
	return (
		Value.Check(scenario, s) &&
		validGraph(s, s.graph) &&
		s.checks.every(
			(c) =>
				c.fromKind !== c.toKind &&
				c.viaKind !== c.fromKind &&
				c.viaKind !== c.toKind &&
				s.nodeKinds.includes(c.fromKind) &&
				s.nodeKinds.includes(c.toKind) &&
				(!c.viaKind || s.nodeKinds.includes(c.viaKind)) &&
				(!c.edgeKind || s.edgeKinds.includes(c.edgeKind)),
		)
	);
}

export function isBoardSnapshot(value: unknown): value is BoardSnapshot {
	return (
		Value.Check(snapshot, value) &&
		validScenario(value.scenario) &&
		(!value.selected || value.scenario.graph.nodes.some((n) => n.id === value.selected))
	);
}

export function isBoardInput(value: unknown): value is BoardInput {
	if (!Value.Check(boardInput, value)) return false;
	switch (value.action) {
		case "open":
		case "suggest":
			return validScenario(value.scenario) && !value.graph;
		case "edit":
			return !!value.revision && !!value.graph && !value.scenario;
		case "hint":
			return !!value.revision && !value.graph && !value.scenario;
	}
}

// A via rule requires a real route and forbids every bypass, including a direct edge.
export function boardChecks(s: BoardScenario) {
	const { nodes, edges } = s.graph;
	return s.checks.map((rule) => {
		const reachable = (excluded?: string) => {
			const seen = new Set<string>();
			const queue = nodes.filter((n) => n.kind === rule.fromKind);
			for (const n of queue) {
				if (seen.has(n.id) || n.kind === excluded) continue;
				seen.add(n.id);
				if (n.kind === rule.toKind) return true;
				for (const e of edges) {
					if (e.from !== n.id || (rule.edgeKind && e.kind !== rule.edgeKind)) continue;
					const next = nodes.find((candidate) => candidate.id === e.to);
					if (next) queue.push(next);
				}
			}
			return false;
		};
		return { label: rule.label, passed: reachable() && (!rule.viaKind || !reachable(rule.viaKind)) };
	});
}

export const boardExamples: BoardScenario[] = [
	{
		title: "URL shortener",
		goal: "Keep short links after a restart. All browser access to durable storage must go through the API.",
		nodeKinds: ["Browser", "API", "Database", "Cache"],
		edgeKinds: ["Request"],
		checks: [
			{ label: "Browser reaches the API", fromKind: "Browser", toKind: "API" },
			{ label: "Database reachable only through the API", fromKind: "Browser", toKind: "Database", viaKind: "API" },
		],
		graph: {
			nodes: [
				{ id: "browser", kind: "Browser", label: "Web client", x: 32, y: 32 },
				{ id: "api", kind: "API", label: "Short link service", x: 32, y: 180 },
			],
			edges: [{ from: "browser", to: "api", kind: "Request" }],
		},
	},
	{
		title: "Evidence and causation",
		goal: "Connect each observation to the claim. Explain whether the evidence establishes causation.",
		nodeKinds: ["Claim", "Evidence", "Alternative"],
		edgeKinds: ["Supports", "Challenges"],
		checks: [
			{ label: "Evidence supports the claim", fromKind: "Evidence", toKind: "Claim", edgeKind: "Supports" },
			{ label: "An alternative challenges the claim", fromKind: "Alternative", toKind: "Claim", edgeKind: "Challenges" },
		],
		graph: {
			nodes: [
				{ id: "claim", kind: "Claim", label: "Tutoring raised scores", x: 135, y: 210 },
				{ id: "scores", kind: "Evidence", label: "Scores rose after tutoring", x: 24, y: 32 },
				{ id: "exam", kind: "Alternative", label: "The second test was easier", x: 246, y: 32 },
			],
			edges: [],
		},
	},
];

export type ExerciseSnapshot = BoardSnapshot | import("./simulation.ts").SimulationSnapshot | import("./experience.ts").ExperienceSnapshot;
