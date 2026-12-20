import { Clapperboard, Maximize2, Minimize2, Pause, Play, RotateCcw, SkipBack, SkipForward, X } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";
import { BoardDivider } from "./exercise-board";
import type { ExerciseWorkspace } from "./exercise-workspace";
import { useStoryFeed } from "./story-client";
import { SPEEDS, useStoryPlayback } from "./story-playback";
import type { StoryShelf } from "./story-state";

const WAITING = { planning: "Planning the story…", writing: "Writing the first scene…" };

function Player({ board, story }: { board: ExerciseWorkspace; story: StoryShelf }) {
	const { act } = board;
	const feed = useStoryFeed(story.id);
	const host = useRef<SVGGElement>(null);
	const play = useStoryPlayback(story.id, feed, {
		host,
		auto: story.auto,
		onScene: (scene) => act({ type: "story", action: { type: "at", scene } }),
		onOver: () => act({ type: "story", action: { type: "end", outcome: "finished" } }),
		control: board.storyControl,
	});
	const { api, status, count } = play;
	const failed = feed.phase === "failed" && count === 0;
	// The scenes there are can still be watched; it stops where the writer stopped.
	const cutShort = feed.phase === "failed" && count > 0 && status === "waiting";
	const nothing = count === 0 && !failed;
	const catching = !nothing && !failed && status === "waiting";
	return (
		<>
			<div className="story-marks" role="group" aria-label="Scenes">
				{Array.from({ length: count }, (_, i) => (
					<button key={i} type="button" aria-label={`Go to scene ${i + 1}`} aria-current={play.scene === i} onClick={() => api?.go(i)}>
						<i ref={(el) => void (play.segments.current[i] = el)} />
					</button>
				))}
			</div>
			<div className="story-stage" style={play.vars} onClick={() => api?.toggle()}>
				<svg
					viewBox="0 0 1080 1480"
					role="img"
					aria-label={story.title}
					strokeLinejoin="round"
					strokeLinecap="round"
					style={nothing || failed ? { display: "none" } : undefined}
				>
					<g ref={host} stroke="none" fill="currentColor" fontWeight={450} />
				</svg>
				{(nothing || failed) && (
					<p className="story-note" role={failed ? "alert" : "status"}>
						{failed ? (
							<>
								Couldn’t make the story.
								{feed.error && <span>{feed.error}</span>}
							</>
						) : (
							WAITING[feed.phase === "writing" ? "writing" : "planning"]
						)}
					</p>
				)}
			</div>
			<div className="story-caption" style={play.vars}>
				{catching && (
					<p className="story-catching" role={cutShort ? "alert" : "status"}>
						{cutShort ? `Couldn’t make the rest of the story.${feed.error ? ` ${feed.error}` : ""}` : "Catching up with the story…"}
					</p>
				)}
				<p aria-hidden={!play.caption} hidden={catching}>
					{play.caption?.line.map((w, i) => (
						<span key={play.caption!.key + i} data-state={w.state}>
							{w.text}{" "}
						</span>
					))}
				</p>
				<i ref={(el) => void (play.think.current = el)} aria-hidden="true" />
			</div>
			{play.refused && <p className="story-refused">Your browser blocked the sound. Press Play to start.</p>}
			{!failed && (
				<div className="story-controls">
					<button
						type="button"
						aria-label={`Speed ${play.speed}×. Change speed`}
						onClick={() => api?.setSpeed(SPEEDS[(SPEEDS.indexOf(play.speed) + 1) % SPEEDS.length]!)}
						className="story-speed"
					>
						{play.speed}×
					</button>
					<button type="button" aria-label="Previous scene" disabled={!count} onClick={() => api?.prev()}>
						<SkipBack size={16} />
					</button>
					<button
						type="button"
						className="story-play"
						data-waiting={status === "waiting" && count > 0 && !cutShort}
						aria-label={status === "playing" || status === "waiting" ? "Pause" : status === "over" ? "Watch again" : "Play"}
						disabled={!count}
						onClick={() => api?.toggle()}
					>
						{status === "playing" || status === "waiting" ? (
							<Pause size={18} />
						) : status === "over" ? (
							<RotateCcw size={18} />
						) : (
							<Play size={18} />
						)}
					</button>
					<button type="button" aria-label="Next scene" disabled={!count || play.scene + 1 >= count} onClick={() => api?.next()}>
						<SkipForward size={16} />
					</button>
				</div>
			)}
		</>
	);
}

export function StoryPanel({ board }: { board: ExerciseWorkspace }) {
	const { act, state, full, setFull } = board;
	const { story } = state;
	const [width, setWidth] = useState<number>();
	if (!story) return null;
	const close = () => {
		setFull(false);
		act({ type: "toggle" });
	};
	// Space plays and pauses, unless it belongs to a control.
	const key = (e: KeyboardEvent) => {
		if (e.key !== " " || (e.target as HTMLElement).closest("button, input, select, textarea, [role=separator]")) return;
		e.preventDefault();
		(e.currentTarget as HTMLElement).querySelector<HTMLButtonElement>(".story-play")?.click();
	};
	return (
		<aside
			className="exercise-board story-panel"
			aria-label="Story"
			tabIndex={-1}
			onKeyDown={key}
			style={{ width: full ? "100%" : (width ?? state.storyWidth ?? "60%"), maxWidth: full ? "100%" : "max(320px, 72%)" }}
		>
			{!full && <BoardDivider label="Resize story" act={act} setWidth={setWidth} />}
			<div className="board-row border-b">
				<Clapperboard size={16} className="shrink-0" />
				<strong className="min-w-0 flex-1 truncate">{story.title}</strong>
				<button aria-label={full ? "Restore split" : "Expand story"} onClick={() => setFull(!full)}>
					{full ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
				</button>
				<button aria-label="Close story" onClick={close}>
					<X size={16} />
				</button>
			</div>
			<Player key={story.id} board={board} story={story} />
		</aside>
	);
}
