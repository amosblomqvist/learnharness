import { ExperienceView } from "./experience-view";
import { useId, useRef, useState, type PointerEvent } from "react";
import { Check, ChevronDown, ChevronLeft, Maximize2, Minimize2, Network, Plus, Trash2, Undo2, X } from "lucide-react";
import { boardChecks, boardExamples, type BoardGraph, type BoardMode, type BoardSnapshot } from "@/src/core";
import { SimulationView } from "./simulation-view";
import type { ExerciseWorkspace } from "./exercise-workspace";

type Node = BoardGraph["nodes"][number];

export function BoardButton({ board }: { board: ExerciseWorkspace }) {
	return (
		<button
			className="lh-no-drag flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
			aria-label="Toggle exercise board"
			aria-expanded={board.state.open}
			onClick={() => board.act({ type: "toggle" })}
		>
			<Network size={15} /> Board
		</button>
	);
}

export function BoardOffer({ board }: { board: ExerciseWorkspace }) {
	const story = board.state.story;
	if (story?.offer)
		return (
			<div className="board-row border-b">
				<strong>{story.title}</strong>
				<span>{story.why}</span>
				<button onClick={() => board.act({ type: "story", action: { type: "skip" } })}>Skip</button>
				<button className="primary" onClick={() => board.act({ type: "story", action: { type: "play", story } })}>
					Play
				</button>
			</div>
		);
	const offerHTML = board.state.studio?.pending;
	if (offerHTML?.action === "suggest" && (!board.state.custom || !board.state.open))
		return (
			<div className="board-row border-b">
				<strong>{offerHTML.definition?.title}</strong>
				<span>{offerHTML.summary}</span>
				<button onClick={() => board.act({ type: "studio", action: { type: "decline" } })}>Decline</button>
				<button
					className="primary"
					onClick={() => {
						board.act({ type: "surface", simulation: false, custom: true });
						if (!board.state.open) board.act({ type: "toggle" });
					}}
				>
					Preview exercise
				</button>
			</div>
		);
	const suggestion = board.state.lab?.pending;
	if (suggestion?.action === "suggest" && (!board.state.simulating || !board.state.open))
		return (
			<div className="board-row border-b">
				<strong>{suggestion.model?.title}</strong>
				<span>{suggestion.summary}</span>
				<button onClick={() => board.act({ type: "lab", action: { type: "decline" } })}>Decline</button>
				<button
					className="primary"
					onClick={() => {
						board.act({ type: "surface", simulation: true });
						if (!board.state.open) board.act({ type: "toggle" });
					}}
				>
					Preview simulation
				</button>
			</div>
		);
	const offer = board.state.proposal;
	if (!offer?.scenario) return null;
	return (
		<div className="flex flex-wrap items-center gap-2 border-b bg-card px-4 py-3 text-sm">
			<div className="min-w-0 flex-1">
				<strong>{offer.scenario.title}</strong>
				<p className="text-muted-foreground">{offer.summary}</p>
			</div>
			<button className="rounded-md px-3 py-1 hover:bg-accent" onClick={() => board.act({ type: "decline" })}>
				Decline
			</button>
			<button className="rounded-md bg-primary px-3 py-1 text-primary-foreground" onClick={() => board.act({ type: "accept" })}>
				{board.state.current ? "Switch exercise" : "Open board"}
			</button>
		</div>
	);
}

function anchor(a: Node, b: Node, gap: number) {
	const dx = b.x - a.x,
		dy = b.y - a.y;
	const scale = 1 / Math.max(Math.abs(dx) / (90 + gap), Math.abs(dy) / (44 + gap), 0.001);
	return [a.x + 90 + dx * scale, a.y + 44 + dy * scale] as const;
}

function Diagram({
	graph,
	selected,
	pick,
	update,
}: {
	graph: BoardGraph;
	selected?: string;
	pick: (id: string) => void;
	update?: (graph: BoardGraph) => void;
}) {
	const arrow = useId();
	const [drag, setDrag] = useState<{ id: string; dx: number; dy: number; node: Node }>();
	const nodes = graph.nodes.map((n) => (drag?.id === n.id ? drag.node : n));
	const clamp = (v: number) => Math.round(Math.max(0, Math.min(4000, v)));
	const move = (node: Node) => update?.({ ...graph, nodes: graph.nodes.map((n) => (n.id === node.id ? node : n)) });
	return (
		<div className="board-scroll">
			<div
				className="board-grid"
				style={{
					width: Math.max(420, ...nodes.map((n) => n.x + 230)),
					height: Math.max(360, ...nodes.map((n) => n.y + 150)),
				}}
			>
				<svg width="100%" height="100%" className="absolute inset-0 text-muted-foreground" aria-label="Connections">
					<defs>
						<marker id={arrow} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
							<path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" />
						</marker>
					</defs>
					{graph.edges.map((e, i) => {
						const from = nodes.find((n) => n.id === e.from)!,
							to = nodes.find((n) => n.id === e.to)!;
						const [x1, y1] = anchor(from, to, 1),
							[x2, y2] = anchor(to, from, 4);
						return (
							<g key={i}>
								<title>
									{from.label} → {e.kind} → {to.label}
								</title>
								<line {...{ x1, y1, x2, y2 }} stroke="currentColor" strokeWidth="1.6" markerEnd={`url(#${arrow})`} />
								<text
									x={(x1 + x2) / 2}
									y={(y1 + y2) / 2 + 4}
									textAnchor="middle"
									fill="currentColor"
									fontSize="12"
									stroke="var(--background)"
									strokeWidth="6"
									paintOrder="stroke"
								>
									{e.kind}
								</text>
							</g>
						);
					})}
				</svg>
				{nodes.map((n) => (
					<button
						key={n.id}
						className="board-node"
						style={{ left: n.x, top: n.y }}
						title={n.label}
						aria-pressed={selected === n.id}
						onClick={() => pick(n.id)}
						onPointerDown={(e) => {
							if (!update || e.button !== 0) return;
							e.currentTarget.setPointerCapture(e.pointerId);
							setDrag({ id: n.id, dx: e.clientX - n.x, dy: e.clientY - n.y, node: n });
						}}
						onPointerMove={(e) => {
							if (drag?.id === n.id) setDrag({ ...drag, node: { ...n, x: clamp(e.clientX - drag.dx), y: clamp(e.clientY - drag.dy) } });
						}}
						onPointerCancel={() => setDrag(undefined)}
						onPointerUp={() => {
							const start = graph.nodes.find((a) => a.id === n.id);
							if (drag && start && (start.x !== n.x || start.y !== n.y)) move({ ...start, x: n.x, y: n.y });
							setDrag(undefined);
						}}
						onKeyDown={(e) => {
							if (!update) return;
							const direction = (
								{ ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] } as Record<string, [number, number]>
							)[e.key];
							if (direction) {
								e.preventDefault();
								e.stopPropagation();
								move({ ...n, x: clamp(n.x + direction[0] * 12), y: clamp(n.y + direction[1] * 12) });
							}
						}}
					>
						<span className="block truncate text-xs text-muted-foreground">{n.kind}</span>
						<span className="mt-1 line-clamp-2 text-sm font-medium">{n.label}</span>
					</button>
				))}
			</div>
		</div>
	);
}

function Editor({ board, snapshot }: { board: ExerciseWorkspace; snapshot: BoardSnapshot }) {
	const { act, selected, select } = board;
	const { graph, nodeKinds, edgeKinds } = snapshot.scenario;
	const [kind, setKind] = useState(nodeKinds[0]!);
	const [relation, setRelation] = useState(edgeKinds[0]!);
	const [connecting, connect] = useState(false);
	const node = graph.nodes.find((n) => n.id === selected);
	const typing = useRef(false);
	const update = (graph: BoardGraph) => act({ type: "change", graph });
	function add() {
		const id = crypto.randomUUID();
		let slot = 0;
		const position = () => ({ x: 24 + (slot % 2) * 222, y: 28 + Math.floor(slot / 2) * 148 });
		while (graph.nodes.some((n) => Math.abs(n.x - position().x) < 190 && Math.abs(n.y - position().y) < 100)) slot++;
		update({ ...graph, nodes: [...graph.nodes, { id, kind, label: kind, ...position() }] });
		select(id);
		connect(false);
	}
	function pick(id: string) {
		if (connecting && node && node.id !== id) {
			if (graph.edges.length < 120 && !graph.edges.some((e) => e.from === node.id && e.to === id && e.kind === relation))
				update({ ...graph, edges: [...graph.edges, { from: node.id, to: id, kind: relation }] });
		} else select(id);
		connect(false);
	}
	return (
		<>
			<div className="board-row border-b">
				<select aria-label="Object type" value={kind} onChange={(e) => setKind(e.target.value)}>
					{nodeKinds.map((k) => (
						<option key={k}>{k}</option>
					))}
				</select>
				<button aria-label="Add object" onClick={add} disabled={graph.nodes.length >= 60}>
					<Plus size={15} />
					Add
				</button>
				<button
					className="ml-auto"
					disabled={!board.state.history.length}
					onClick={() => {
						act({ type: "undo" });
						connect(false);
					}}
				>
					<Undo2 size={15} />
					Undo
				</button>
			</div>
			<Diagram graph={graph} selected={selected} pick={pick} update={update} />
			{node ? (
				<div className="board-inspector border-t">
					<div className="board-row">
						<input
							key={node.id}
							aria-label="Object label"
							value={node.label}
							maxLength={180}
							onFocus={(e) => e.currentTarget.select()}
							onBlur={() => {
								typing.current = false;
							}}
							onKeyDown={(e) => {
								if (e.key === "Enter") e.currentTarget.blur();
							}}
							onChange={(e) => {
								const label = e.target.value;
								if (!label.trim()) {
									e.target.select();
									return;
								}
								act({
									type: "change",
									coalesce: typing.current,
									graph: { ...graph, nodes: graph.nodes.map((n) => (n.id === node.id ? { ...n, label } : n)) },
								});
								typing.current = true;
							}}
						/>
						<button
							aria-label="Delete object"
							onClick={() => {
								update({
									nodes: graph.nodes.filter((n) => n !== node),
									edges: graph.edges.filter((e) => e.from !== node.id && e.to !== node.id),
								});
								select(undefined);
								connect(false);
							}}
						>
							<Trash2 size={15} />
						</button>
						<button
							aria-label="Clear selection"
							onClick={() => {
								select(undefined);
								connect(false);
							}}
						>
							<X size={15} />
						</button>
					</div>
					<div className="board-row pt-0">
						<select aria-label="Connection type" value={relation} onChange={(e) => setRelation(e.target.value)}>
							{edgeKinds.map((k) => (
								<option key={k}>{k}</option>
							))}
						</select>
						<button className="primary" disabled={graph.nodes.length < 2 || graph.edges.length >= 120} onClick={() => connect(!connecting)}>
							{connecting ? "Cancel" : "Connect"}
						</button>
						{connecting && <span role="status">Pick a destination</span>}
					</div>
					{graph.edges.map((e, i) =>
						e.from === node.id || e.to === node.id ? (
							<div className="board-row pt-0" key={i}>
								<span className="min-w-0 flex-1 truncate">
									{graph.nodes.find((n) => n.id === e.from)?.label} → {e.kind} → {graph.nodes.find((n) => n.id === e.to)?.label}
								</span>
								<button
									aria-label="Remove connection"
									onClick={() => update({ ...graph, edges: graph.edges.filter((edge) => edge !== e) })}
								>
									<X size={14} />
								</button>
							</div>
						) : null,
					)}
				</div>
			) : (
				<p className="border-t px-4 py-3 text-xs text-muted-foreground">Select an object to name it, connect it or discuss it in chat.</p>
			)}
		</>
	);
}

const resize = (e: PointerEvent<HTMLDivElement>) => {
	const panel = e.currentTarget.parentElement!;
	return Math.max(340, Math.min(panel.parentElement!.clientWidth - 300, panel.getBoundingClientRect().right - e.clientX));
};

/** The drag handle on the left edge of a right-hand panel. */
export function BoardDivider({
	label,
	act,
	setWidth,
}: {
	label: string;
	act: ExerciseWorkspace["act"];
	setWidth: (width: number | undefined) => void;
}) {
	return (
		<div
			className="board-divider"
			role="separator"
			aria-orientation="vertical"
			aria-label={label}
			tabIndex={0}
			onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
			onPointerMove={(e) => {
				if (e.currentTarget.hasPointerCapture(e.pointerId)) setWidth(resize(e));
			}}
			onPointerUp={(e) => {
				act({ type: "resize", width: resize(e) });
				setWidth(undefined);
			}}
			onPointerCancel={() => setWidth(undefined)}
			onKeyDown={(e) => {
				if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
					e.preventDefault();
					act({
						type: "resize",
						width: Math.max(340, e.currentTarget.parentElement!.clientWidth + (e.key === "ArrowLeft" ? 32 : -32)),
					});
				}
			}}
		/>
	);
}

export function ExercisePanel({ board, ask, disabled }: { board: ExerciseWorkspace; disabled: boolean; ask: (message: string) => void }) {
	const { act, state, full, setFull } = board;
	const { current, proposal, attempts } = state;
	const sim = state.simulating && (state.lab?.current || state.lab?.pending) ? state.lab : undefined;
	const studio = state.custom && (state.studio?.current || state.studio?.pending) ? state.studio : undefined;
	const active = studio ?? sim ?? current;
	const [picking, setPicker] = useState<typeof active>();
	const picker = !!picking && picking === active;
	const [attempt, view] = useState<BoardSnapshot>();
	const [checked, check] = useState<string>();
	const [width, setWidth] = useState<number>();
	const preview = proposal?.action === "edit" ? proposal.graph : undefined;
	const choose = !active || picker;
	const closeFull = () => setFull(false);
	const review = (prompt: string) => {
		closeFull();
		ask(prompt);
	};
	return (
		<aside
			className="exercise-board"
			aria-label="Exercise board"
			style={{ width: full ? "100%" : (width ?? state.width), maxWidth: full ? "100%" : "max(320px, 72%)" }}
		>
			{!full && <BoardDivider label="Resize exercise board" act={act} setWidth={setWidth} />}
			<div className="board-row border-b">
				<button
					aria-label="Choose exercise"
					className="min-w-0 flex-1 justify-start"
					onClick={() => {
						view(undefined);
						setPicker(picker ? undefined : active);
					}}
				>
					<Network size={16} />
					<strong className="truncate">
						{choose
							? "Exercise board"
							: (studio?.current?.definition.title ??
								studio?.pending?.definition?.title ??
								sim?.current?.model.title ??
								sim?.pending?.model?.title ??
								current?.scenario.title)}
					</strong>
					{active && <ChevronDown size={14} />}
				</button>
				{studio?.current && !choose && !studio.pending && (
					<select
						aria-label="Board mode"
						value={studio.current.mode}
						onChange={(e) => act({ type: "studio", action: { type: "mode", mode: e.target.value as BoardMode } })}
					>
						{["Explain", "Practice", "Test"].map((m) => (
							<option key={m}>{m}</option>
						))}
					</select>
				)}
				{sim?.current && !choose && !sim.pending && (
					<select
						aria-label="Board mode"
						value={sim.current.mode}
						onChange={(e) => act({ type: "lab", action: { type: "mode", mode: e.target.value as BoardMode } })}
					>
						{["Explain", "Practice", "Test"].map((m) => (
							<option key={m}>{m}</option>
						))}
					</select>
				)}
				{!studio && !sim && current && !choose && !attempt && (
					<select aria-label="Board mode" value={current.mode} onChange={(e) => act({ type: "mode", mode: e.target.value as BoardMode })}>
						{["Explain", "Practice", "Test"].map((m) => (
							<option key={m}>{m}</option>
						))}
					</select>
				)}
				<button aria-label={full ? "Restore split" : "Expand board"} onClick={() => setFull(!full)}>
					{full ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
				</button>
				<button
					aria-label="Close board"
					onClick={() => {
						closeFull();
						act({ type: "toggle" });
					}}
				>
					<X size={16} />
				</button>
			</div>
			{board.failed && <p role="alert">Storage unavailable. Changes may be lost on reload.</p>}
			{state.notice && (
				<p className="px-4 pt-3 text-xs" role="status">
					{state.notice}
				</p>
			)}
			{choose ? (
				<div className="grid gap-3 p-5">
					{state.studio?.current && (
						<button
							className="rounded-lg border p-3 text-left"
							onClick={() => {
								act({ type: "surface", simulation: false, custom: true });
								setPicker(undefined);
							}}
						>
							Resume {state.studio.current.definition.title}
						</button>
					)}
					{state.lab?.current && (
						<button
							className="rounded-lg border p-3 text-left"
							onClick={() => {
								act({ type: "surface", simulation: true });
								setPicker(undefined);
							}}
						>
							Resume {state.lab.current.model.title}
						</button>
					)}
					{current && (
						<button
							onClick={() => {
								act({ type: "surface", simulation: false });
								setPicker(undefined);
							}}
						>
							<ChevronLeft size={15} />
							Resume {current.scenario.title}
						</button>
					)}
					<h2 className="font-medium">Choose an exercise</h2>
					<p className="text-sm text-muted-foreground">
						{current
							? "Starting a new exercise replaces the current draft."
							: "Try a diagram or ask in chat for a simulation, such as “Show me how a pendulum’s length changes its swing.”"}
					</p>
					{boardExamples.map((scenario) => (
						<button
							key={scenario.title}
							className="grid gap-1 rounded-xl border p-4 text-left hover:bg-accent"
							onClick={() => {
								act({ type: "start", scenario, mode: "Practice" });
								setPicker(undefined);
								board.select(undefined);
							}}
						>
							<strong className="text-sm">{scenario.title}</strong>
							<span className="text-sm text-muted-foreground">{scenario.goal}</span>
						</button>
					))}
				</div>
			) : studio ? (
				<ExperienceView key={board.chatId} board={board} review={review} disabled={disabled} />
			) : sim ? (
				<SimulationView key={board.chatId} board={board} review={review} disabled={disabled} />
			) : !current ? null : attempt ? (
				<>
					<div className="board-row">
						<button onClick={() => view(undefined)}>
							<ChevronLeft size={16} />
							Back to current board
						</button>
						Unaided · {attempt.scenario.title}
					</div>
					<Diagram graph={attempt.scenario.graph} pick={() => {}} />
				</>
			) : (
				<>
					<p className="px-4 py-3 text-sm">{current.scenario.goal}</p>
					{preview ? (
						<>
							<div className="board-row bg-accent">
								<strong>Tutor preview</strong>
								{proposal?.summary}
							</div>
							<Diagram graph={preview} pick={() => {}} />
							<div className="board-row border-t">
								<button onClick={() => act({ type: "decline" })}>Decline</button>
								<button className="primary" onClick={() => act({ type: "accept" })}>
									<Check size={15} />
									Apply edit
								</button>
							</div>
						</>
					) : (
						<>
							<Editor
								key={JSON.stringify([current.scenario.title, current.scenario.nodeKinds, current.scenario.edgeKinds])}
								board={board}
								snapshot={current}
							/>
							{checked === current.revision && (
								<div role="status" className="max-h-32 overflow-auto border-t px-4 py-2 text-sm">
									{boardChecks(current.scenario).map((c, i) => (
										<p key={i}>
											{c.passed ? "✓ Passed" : "○ Check"} · {c.label}
										</p>
									))}
									<p className="text-xs text-muted-foreground">The tutor reviews your reasoning in chat.</p>
								</div>
							)}
							<div className="board-row border-t">
								{current.mode === "Test" ? (
									<button disabled={disabled} onClick={() => review("Give me a hint on this board.")}>
										Hint · save test and practice
									</button>
								) : (
									<button disabled={disabled} onClick={() => review("Give me a hint on this board.")}>
										Hint
									</button>
								)}
								{current.scenario.checks.length > 0 && current.mode !== "Test" && (
									<button onClick={() => check(current.revision)}>Run checks</button>
								)}
								<button
									disabled={disabled}
									className="primary ml-auto"
									onClick={() => review("Review my board and explain which requirements I met.")}
								>
									{current.mode === "Test" ? "Submit for review" : "Ask for review"}
								</button>
							</div>
						</>
					)}
					{attempts.length > 0 && (
						<div className="board-row border-t">
							<select aria-label="Unaided attempts" value="" onChange={(e) => view(attempts[Number(e.target.value)])}>
								<option value="" disabled>
									Unaided attempts ({attempts.length})
								</option>
								{attempts.map((a, i) => (
									<option key={a.revision} value={i}>
										{i + 1} · {a.scenario.title}
									</option>
								))}
							</select>
						</div>
					)}
				</>
			)}
		</aside>
	);
}
