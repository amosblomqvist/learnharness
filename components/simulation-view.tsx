import { useMemo, useEffect, useRef, useState } from "react";
import { Pause, Play, RotateCcw, Undo2 } from "lucide-react";
import {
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
		<svg viewBox={bounds} aria-label="Simulation frame" className="mx-auto max-h-52 w-full">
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

function LineChart({ rows, columns, frame }: { rows: number[][]; columns: string[]; frame: number }) {
	const [series, select] = useState(1);
	const index = series < columns.length ? series : 1;
	const values = rows.map((r) => r[index]!);
	const min = Math.min(...values),
		max = Math.max(...values);
	const middle = Math.abs(max + min) < (max - min) * 0.01 ? 0 : (max + min) / 2;
	const first = rows[0]![0]!,
		last = rows.at(-1)![0]!;
	const x = (i: number) => 60 + (326 * (rows[i]![0]! - first)) / (last - first);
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
			<svg viewBox="0 0 400 140" className="mx-auto max-h-52 w-full" aria-label={columns[index] + " over " + columns[0]}>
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
			<LineChart {...{ rows, columns, frame }} />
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

function useSimulation(snapshot: SimulationSnapshot | undefined) {
	const [result, set] = useState<{ key: string; output?: SimulationOutput; error?: string }>();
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
					set({ key, ...e.data });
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
	return result?.key === key ? result : undefined;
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
		<div className="grid gap-3">
			{snapshot.model.controls.map((c, i) => (
				<label key={c.id}>
					<span className="mb-1 flex justify-between gap-2">
						{c.label}
						<strong className="tabular-nums">
							{format(snapshot.values[i]!)} {c.unit}
						</strong>
					</span>
					{change && (
						<input
							type="range"
							aria-label={c.label}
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
				</label>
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
	const playback =
		saved && !proposed ? saved.run : shown && output?.output ? { setup: shown, output: output.output } : undefined;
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
					key={JSON.stringify([playback.setup.revision, title, replay])}
					run={playback}
					auto={!title && !!replay && replay === output?.key}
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
				<section>
					<h3 className="mb-2 font-semibold">Saved runs</h3>
					<table>
						<thead>
							<tr>
								<th>Experiment</th>
								<th>Settings</th>
								<th>Final values</th>
							</tr>
						</thead>
						<tbody>
							{runs
								.slice()
								.reverse()
								.map((r) => (
									<tr key={r.run}>
										<td>
											<button
												className="text-left underline underline-offset-2"
												onClick={() =>
													loadRun(chatId, r.run).then((run) => {
														inspect(undefined);
														view({ id: r.run, run });
													}, storageError)
												}
											>
												#{r.run} {r.title}
											</button>
										</td>
										<td>
											{r.values.map((v, i) => (
												<div key={i}>
													{r.controls[i]} · {format(v)}
												</div>
											))}
										</td>
										<td>
											{r.last.map((v, i) => (
												<div key={i}>
													{r.columns[i]} · {format(v)}
												</div>
											))}
										</td>
									</tr>
								))}
						</tbody>
					</table>
				</section>
			)}
		</div>
	);
}
