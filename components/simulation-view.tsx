import { type PointerEvent, useMemo, useEffect, useRef, useState } from "react";
import { Pause, Play, RotateCcw, Undo2 } from "lucide-react";
import {
	fits,
	type Control,
	migrateSimulation,
	type SimulationOutput,
	type SimulationSnapshot,
	type SimulationResult,
	type Mark,
} from "@/src/core";
import { loadRun, listRuns, saveRun, type Run } from "./simulation-runs";
import type { ExerciseWorkspace } from "./exercise-workspace";
import type { LabAction } from "./simulation-state";

const format = new Intl.NumberFormat("en", { maximumSignificantDigits: 5 }).format;
const palette = [
	"var(--foreground)",
	"var(--sim-one)",
	"var(--sim-two)",
	"var(--sim-three)",
	"var(--sim-four)",
	"var(--sim-five)",
];

// Use one viewport for the whole run so moving objects never change the camera.
function drawingBounds(frames: Mark[][]) {
	let left = 0,
		top = 0,
		right = 400,
		bottom = 160;
	function include(x: number, y: number, padding = 2) {
		left = Math.min(left, x - padding);
		top = Math.min(top, y - padding);
		right = Math.max(right, x + padding);
		bottom = Math.max(bottom, y + padding);
	}
	for (const frame of frames)
		for (const mark of frame) {
			const x = mark[1],
				y = mark[2];
			include(x, y);
			switch (mark[0]) {
				case "line":
					include(mark[3], mark[4]);
					break;
				case "rect":
					include(x + mark[3], y + mark[4]);
					break;
				case "circle":
					include(x, y, mark[3] + 2);
					break;
				case "text":
					include(x, y - 12);
					include(x + mark[3].length * 7, y + 3);
					break;
			}
		}
	return [left, top, right - left, bottom - top].join(" ");
}

function Drawing({ frames, frame }: { frames: Mark[][]; frame: number }) {
	const bounds = useMemo(() => drawingBounds(frames), [frames]);
	const marks = frames[frame]!;
	return (
		<svg viewBox={bounds} aria-label="Simulation frame" className="sim-drawing">
			{marks.map((m, i) => {
				switch (m[0]) {
					case "line":
						return (
							<line
								key={i}
								x1={m[1]}
								y1={m[2]}
								x2={m[3]}
								y2={m[4]}
								stroke={palette[m[5]]}
								strokeWidth={2}
								strokeLinecap="round"
							/>
						);
					case "rect":
						return <rect key={i} x={m[1]} y={m[2]} width={m[3]} height={m[4]} rx={2} fill={palette[m[5]]} />;
					case "circle":
						return <circle key={i} cx={m[1]} cy={m[2]} r={m[3]} fill={palette[m[4]]} />;
					case "text":
						return (
							<text key={i} x={m[1]} y={m[2]} fontSize={12} fill={palette[m[4]]}>
								{m[3]}
							</text>
						);
				}
			})}
		</svg>
	);
}

function axisLabel(value: number) {
	const label = format(value);
	return label.length <= 7 ? label : value.toExponential(1);
}

function LineChart({
	rows,
	columns,
	frame,
	scrub,
}: {
	rows: number[][];
	columns: string[];
	frame: number;
	scrub: (i: number) => void;
}) {
	const [hover, inspect] = useState<number>();
	const dragging = useRef<number | undefined>(undefined);
	const [series, select] = useState(1);
	const index = series < columns.length ? series : 1;
	const values = rows.map((r) => r[index]!);
	const min = Math.min(...values),
		max = Math.max(...values);
	const middle = Math.abs(max + min) < (max - min) * 0.01 ? 0 : (max + min) / 2;
	const first = rows[0]![0]!,
		last = rows.at(-1)![0]!;
	const x = (i: number) => 60 + (326 * (rows[i]![0]! - first)) / (last - first);
	function point(e: PointerEvent<SVGSVGElement>) {
		if (!e.isPrimary) return;
		const matrix = e.currentTarget.getScreenCTM();
		if (!matrix) return;
		const local = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse());
		let nearest = 0;
		for (let i = 1; i < rows.length; i++) if (Math.abs(x(i) - local.x) < Math.abs(x(nearest) - local.x)) nearest = i;
		inspect(nearest);
		if (dragging.current === e.pointerId) scrub(nearest);
	}
	const y = (v: number) => (min === max ? 62 : 106 - (88 * (v - min)) / (max - min));
	return (
		<div>
			<div className="flex items-center justify-between gap-2">
				{columns.length === 2 ? (
					<strong>{columns[1]}</strong>
				) : (
					<select aria-label="Chart series" value={index} onChange={(e) => select(Number(e.target.value))}>
						{columns.slice(1).map((label, i) => (
							<option key={i} value={i + 1}>
								{label}
							</option>
						))}
					</select>
				)}
				<strong className="text-base tabular-nums">{format(values[frame]!)}</strong>
			</div>
			<svg
				viewBox="0 0 400 140"
				className="sim-chart"
				onPointerDown={(e) => {
					if (!e.isPrimary || e.button !== 0) return;
					e.currentTarget.setPointerCapture(e.pointerId);
					dragging.current = e.pointerId;
					point(e);
				}}
				onPointerMove={point}
				onPointerLeave={() => inspect(undefined)}
				onLostPointerCapture={() => {
					dragging.current = undefined;
					inspect(undefined);
				}}
				aria-label={columns[index] + " over " + columns[0]}
			>
				{(min === max ? [min] : [min, middle, max]).map((v, i) => (
					<g key={i}>
						<line x1="60" x2="386" y1={y(v)} y2={y(v)} stroke="var(--border)" strokeDasharray="3 3" />
						<text x="54" y={y(v) + 4} textAnchor="end">
							{axisLabel(v)}
						</text>
					</g>
				))}
				<polyline
					points={values.map((v, i) => x(i) + "," + y(v)).join(" ")}
					fill="none"
					stroke={palette[1]}
					strokeWidth="2"
					strokeLinejoin="round"
				/>
				<line x1={x(frame)} x2={x(frame)} y1="13" y2="110" stroke="currentColor" opacity=".45" />
				<circle cx={x(frame)} cy={y(values[frame]!)} r="4" fill={palette[1]} stroke="var(--background)" />
				{hover !== undefined && (
					<g pointerEvents="none">
						<circle cx={x(hover)} cy={y(values[hover]!)} r={4} fill={palette[1]} stroke="var(--card)" />
						<g transform={`translate(${Math.min(264, Math.max(4, x(hover) - 66))},${y(values[hover]!) > 58 ? 4 : 80})`}>
							<rect width="132" height="25" rx="6" fill="var(--foreground)" />
							<text x="66" y="16" textAnchor="middle" fill="var(--background)" fontSize="11">
								{axisLabel(rows[hover]![0]!)} · {axisLabel(values[hover]!)}
							</text>
						</g>
					</g>
				)}
				<text x="60" y="130">
					{axisLabel(first)}
				</text>
				<text x="220" y="130" textAnchor="middle">
					{columns[0]}
				</text>
				<text x="386" y="130" textAnchor="end">
					{axisLabel(last)}
				</text>
			</svg>
		</div>
	);
}

function Playback({ run, auto }: { run: Run; auto: boolean }) {
	const {
		output: { rows, frames },
		setup: {
			model: { columns },
		},
	} = run;
	const [frame, seek] = useState(0);
	const [playing, play] = useState(auto && !window.matchMedia("(prefers-reduced-motion: reduce)").matches);
	const last = rows.length - 1;
	useEffect(() => {
		if (!playing) return;
		const start = performance.now(),
			from = frame;
		let handle: number;
		const tick = (now: number) => {
			const to = Math.min(last, from + Math.floor((Math.max(0, now - start) * last) / 8000));
			seek(to);
			if (to === last) play(false);
			else handle = requestAnimationFrame(tick);
		};
		handle = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(handle);
	}, [playing, last]);
	return (
		<>
			{frames && (
				<div className="sim-stage">
					<Drawing frames={frames} frame={frame} />
				</div>
			)}
			<div className="flex items-center gap-3">
				<button
					className="sim-play"
					aria-label={playing ? "Pause" : frame === last ? "Replay" : "Play"}
					onClick={() => {
						if (frame === last) seek(0);
						play(!playing);
					}}
				>
					{playing ? <Pause size={15} /> : frame === last ? <RotateCcw size={15} /> : <Play size={15} />}
				</button>
				<input
					aria-label="Playback position"
					style={track(frame, 0, last)}
					type="range"
					min={0}
					max={last}
					value={frame}
					onChange={(e) => {
						play(false);
						seek(+e.target.value);
					}}
				/>
				<span className="tabular-nums">
					{columns[0]} · {format(rows[frame]![0]!)}
				</span>
			</div>
			<LineChart
				{...{ rows, columns, frame }}
				scrub={(i) => {
					play(false);
					seek(i);
				}}
			/>
			<details>
				<summary>Results · {rows.length} samples</summary>
				<div className="max-h-56 overflow-auto">
					<table>
						<thead>
							<tr>
								{columns.map((c) => (
									<th key={c}>{c}</th>
								))}
							</tr>
						</thead>
						<tbody>
							{rows.map((r, i) => (
								<tr key={i} aria-current={i === frame}>
									{r.map((v, j) => (
										<td key={j}>{format(v)}</td>
									))}
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</details>
		</>
	);
}

function useSimulation(
	snapshot: SimulationSnapshot | undefined,
): { key: string; output?: SimulationOutput; previous?: SimulationOutput; error?: string } | undefined {
	const [result, set] = useState<{
		model?: SimulationSnapshot["model"];
		key: string;
		output?: SimulationOutput;
		error?: string;
	}>();
	const key = snapshot ? JSON.stringify([snapshot.model, snapshot.values]) : "";
	useEffect(() => {
		if (!snapshot) return;
		let worker: Worker | undefined, timeout: number;
		const fail = (message: string) => {
			worker?.terminate();
			window.clearTimeout(timeout);
			set({ key, error: message.slice(0, 300) });
		};
		const timer = window.setTimeout(() => {
			try {
				worker = new Worker(new URL("./simulation.worker.ts", import.meta.url), { type: "module" });
				timeout = window.setTimeout(() => fail("The simulation took too long."), 5000);
				worker.onerror = (e) => fail(e.message || "Unable to start simulation.");
				worker.onmessage = (e) => {
					window.clearTimeout(timeout);
					worker?.terminate();
					set({ key, model: snapshot.model, ...e.data });
				};
				worker.postMessage(snapshot);
			} catch (e) {
				fail(String(e));
			}
		}, 150);
		return () => {
			window.clearTimeout(timer);
			window.clearTimeout(timeout);
			worker?.terminate();
		};
	}, [key]);
	return result?.key === key
		? result
		: result?.output && result.model === snapshot?.model
			? { key: result.key, previous: result.output }
			: undefined;
}

function track(value: number, min: number, max: number) {
	return {
		backgroundImage: `linear-gradient(to right, var(--sim-one) ${(100 * (value - min)) / (max - min)}%, var(--border) 0)`,
	};
}

function NumericValue({ control, value, commit }: { control: Control; value: number; commit: (n: number) => void }) {
	const [draft, set] = useState<string>();
	return (
		<input
			className="sim-value"
			aria-label={control.label + " value"}
			type="number"
			min={control.min}
			max={control.max}
			step={control.step}
			value={draft ?? value}
			onFocus={(e) => e.target.select()}
			onChange={(e) => set(e.target.value)}
			onKeyDown={(e) => {
				if (e.key === "Escape") {
					e.currentTarget.value = String(value);
					e.currentTarget.blur();
				} else if (e.key === "Enter") e.currentTarget.blur();
			}}
			onBlur={(e) => {
				const n = e.target.valueAsNumber;
				if (n !== value && fits(control, n)) commit(n);
				set(undefined);
			}}
		/>
	);
}

function Inputs({
	snapshot,
	change,
}: {
	snapshot: SimulationSnapshot;
	change?: (values: number[], coalesce: boolean) => void;
}) {
	const editing = useRef(false);
	return (
		<div className="sim-inputs">
			{snapshot.model.controls.map((c, i) => (
				<div className="sim-control" key={c.id}>
					<span className="mb-1 flex justify-between gap-2">
						<span>{c.unit && c.label.endsWith(" (" + c.unit + ")") ? c.label.slice(0, -c.unit.length - 3) : c.label}</span>
						<span className="sim-reading">
							{change ? (
								<NumericValue
									control={c}
									value={snapshot.values[i]!}
									commit={(n) =>
										change(
											snapshot.values.map((v, j) => (j === i ? n : v)),
											false,
										)
									}
								/>
							) : (
								format(snapshot.values[i]!)
							)}{" "}
							{c.unit}
						</span>
					</span>
					{change && (
						<input
							type="range"
							aria-label={c.label}
							style={track(snapshot.values[i]!, c.min, c.max)}
							min={c.min}
							max={c.max}
							step={c.step}
							value={snapshot.values[i]}
							onPointerDown={() => (editing.current = false)}
							onPointerUp={() => (editing.current = false)}
							onKeyDown={() => (editing.current = false)}
							onChange={(e) => {
								change(
									snapshot.values.map((v, j) => (j === i ? +e.target.value : v)),
									editing.current,
								);
								editing.current = true;
							}}
						/>
					)}
				</div>
			))}
		</div>
	);
}

export function SimulationView({
	board,
	review,
	disabled,
}: {
	board: ExerciseWorkspace;
	review: (prompt: string) => void;
	disabled: boolean;
}) {
	const { chatId, state } = board;
	const act = (action: LabAction) => board.act({ type: "lab", action });
	const { current, pending, history, attempts, notice } = state.lab!;
	const panel = useRef<HTMLDivElement>(null);
	const [runs, setRuns] = useState<SimulationResult[]>([]);
	const [saved, view] = useState<{ id: number; run: Run }>();
	const [attempt, inspect] = useState<SimulationSnapshot>();
	const [problem, report] = useState("");
	const [saving, save] = useState(false);
	const [replay, setReplay] = useState("");
	useEffect(() => {
		panel.current?.scrollTo(0, 0);
	}, [pending, saved, attempt, current?.model]);
	const preview = pending?.model ? migrateSimulation(current, pending.model) : undefined;
	const proposed =
		pending?.model && preview
			? {
					model: pending.model,
					values: preview.settings,
					mode: current?.mode ?? pending.mode ?? "Practice",
					revision: "preview",
					recent: [],
				}
			: undefined;
	const shown = proposed ?? attempt ?? current;
	const output = useSimulation(saved && !proposed ? undefined : shown);
	const storageError = () => report("Run history is unavailable. Check this browser’s storage.");
	useEffect(() => {
		listRuns(chatId).then(setRuns, storageError);
	}, [chatId]);
	useEffect(() => {
		if (output?.error && current && !proposed && !attempt && !saved && current.error !== output.error)
			act({ type: "error", message: output.error, revision: current.revision });
	}, [output, current]);
	async function run() {
		if (!current || !output?.output || saving) return;
		save(true);
		try {
			const result = await saveRun(chatId, current, output.output);
			setRuns((rs) => [...rs, result]);
			report("");
			setReplay(output.key);
			act({ type: "run", result, revision: current.revision });
		} catch {
			storageError();
		} finally {
			save(false);
		}
	}
	const data = output?.output ?? output?.previous;
	const playback = saved && !proposed ? saved.run : shown && data ? { setup: shown, output: data } : undefined;
	const title =
		saved && !proposed
			? "Run " + saved.id + " · " + saved.run.setup.model.title
			: attempt && !proposed
				? "Unaided attempt"
				: undefined;
	return (
		<div ref={panel} className="simulation">
			{notice && <p role="status">{notice}</p>}
			{problem && <p role="alert">{problem}</p>}
			{proposed && (
				<div className="sim-preview">
					<strong>
						{pending?.action === "suggest" ? "Suggested simulation" : "Tutor preview"} · {proposed.model.title}
					</strong>
					<p>{pending?.summary}</p>
					{preview?.resets.length ? (
						<>
							<strong>These settings would reset</strong>
							<ul>
								{preview.resets.map((r, i) => (
									<li key={i}>{r}</li>
								))}
							</ul>
							<p>Saved runs stay available.</p>
						</>
					) : null}
					<div className="board-row">
						<button onClick={() => act({ type: "decline" })}>Decline</button>
						<button
							className="primary"
							disabled={!output?.output}
							onClick={() => {
								view(undefined);
								inspect(undefined);
								act({ type: "accept" });
							}}
						>
							{preview?.resets.length ? "Apply and reset" : "Apply edit"}
						</button>
					</div>
				</div>
			)}
			{title && (
				<div className="flex items-center justify-between">
					<strong>{title}</strong>
					<button
						onClick={() => {
							view(undefined);
							inspect(undefined);
						}}
					>
						Back to experiment
					</button>
				</div>
			)}
			<p>{(saved && !proposed ? saved.run.setup : shown)?.model.goal}</p>
			{saved && !proposed ? (
				<Inputs snapshot={{ ...saved.run.setup, recent: [] }} />
			) : (
				shown && (
					<Inputs
						snapshot={shown}
						change={proposed || attempt || saving ? undefined : (values, coalesce) => act({ type: "set", values, coalesce })}
					/>
				)
			)}
			{!title && !proposed && current && (
				<div className="board-row">
					<button disabled={!history.length || saving} onClick={() => act({ type: "undo" })}>
						<Undo2 size={15} />
						Undo
					</button>
					<button className="primary ml-auto" disabled={!output?.output || saving} onClick={run}>
						<Play size={14} />
						Run experiment
					</button>
				</div>
			)}
			{playback ? (
				<Playback
					key={JSON.stringify([output?.key, title, replay, runs.length])}
					run={playback}
					auto={!title && !!replay && replay === output?.key && !!output?.output}
				/>
			) : output?.error ? (
				<div role="alert">Simulation error · {output.error}</div>
			) : (
				<p role="status">Preparing simulation…</p>
			)}
			{!title && !proposed && current && (
				<div className="board-row">
					<button disabled={disabled} onClick={() => review("Give me a hint about the simulation.")}>
						{current.mode === "Test" ? "Hint · save test and practice" : "Hint"}
					</button>
					<button
						className="ml-auto"
						disabled={disabled}
						onClick={() =>
							review(
								output?.error
									? "Fix the simulation error and preserve my settings."
									: "Review my experiment and the results of my runs.",
							)
						}
					>
						{output?.error ? "Ask for repair" : "Ask for review"}
					</button>
				</div>
			)}
			{!proposed && attempts.length > 0 && (
				<select
					value=""
					aria-label="Unaided attempts"
					onChange={(e) => {
						view(undefined);
						inspect(attempts[+e.target.value]);
					}}
				>
					<option value="" disabled>
						Unaided attempts ({attempts.length})
					</option>
					{attempts.map((a, i) => (
						<option key={a.revision} value={i}>
							{i + 1} · {a.model.title}
						</option>
					))}
				</select>
			)}
			{!proposed && runs.length > 0 && (
				<section className="sim-runs">
					<h3>
						Saved runs <span>{runs.length}</span>
					</h3>
					{runs
						.slice()
						.reverse()
						.map((r) => (
							<details key={r.run}>
								<summary>
									<span>
										#{r.run} {r.title}
									</span>
									<strong>
										{r.columns[1]} · {format(r.last[1]!)}
									</strong>
								</summary>
								<div className="sim-comparison">
									{[r.controls, r.columns].map((labels, j) => (
										<div key={j}>
											<h4>{j ? "Final values" : "Settings"}</h4>
											{labels.map((label, i) => (
												<div key={i}>
													<span>{label}</span>
													<b>{format((j ? r.last : r.values)[i]!)}</b>
												</div>
											))}
										</div>
									))}
								</div>
								<button
									className="sim-replay"
									onClick={() =>
										loadRun(chatId, r.run).then((run) => {
											inspect(undefined);
											view({ id: r.run, run });
										}, storageError)
									}
								>
									<RotateCcw size={13} />
									Replay run {r.run}
								</button>
							</details>
						))}
				</section>
			)}
		</div>
	);
}
