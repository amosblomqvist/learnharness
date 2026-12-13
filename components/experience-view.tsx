import { useLayoutEffect, useRef, useState } from "react";
import { migrateExperience, type ExperienceSnapshot } from "@/src/core";
import { experienceDocument } from "../lib/experience-document";
import type { ExerciseWorkspace } from "./exercise-workspace";
import type { StudioAction } from "./experience-state";

function theme() {
	const style = getComputedStyle(document.documentElement);
	return {
		"--scheme": style.colorScheme,
		...Object.fromEntries(
			[
				"background",
				"foreground",
				"card",
				"border",
				"muted-foreground",
				"primary",
				"primary-foreground",
				"accent",
				"info",
				"lh-accent",
				"lh-success",
				"lh-error",
				"lh-warning",
				"font-ui",
				"font-mono",
				"radius",
			].flatMap((name) => {
				const key = "--" + name,
					value = style.getPropertyValue(key).trim();
				return value ? [[key, value]] : [];
			}),
		),
	};
}

function ExperienceFrame({
	snapshot,
	receive,
}: {
	snapshot: ExperienceSnapshot;
	receive?: (type: "save" | "error", value: string) => void;
}) {
	const frame = useRef<HTMLIFrameElement>(null);
	// Never replace a live iframe on learner saves. Only a new document, undo or mode change remounts it.
	const [instance] = useState(() => crypto.randomUUID());
	const [source] = useState(() =>
		experienceDocument(snapshot.definition.html, snapshot.state, snapshot.mode, theme(), instance),
	);
	const handler = useRef(receive);
	useLayoutEffect(() => {
		handler.current = receive;
	});
	useLayoutEffect(() => {
		const target = frame.current!;
		function message(e: MessageEvent) {
			if (e.source !== target.contentWindow || e.data?.instance !== instance || typeof e.data.value !== "string") return;
			if (e.data.type === "experience-save") handler.current?.("save", e.data.value);
			if (e.data.type === "experience-error") handler.current?.("error", e.data.value);
		}
		window.addEventListener("message", message);
		const observer = new MutationObserver(() => target.contentWindow?.postMessage({ instance, theme: theme() }, "*"));
		observer.observe(document.documentElement, { attributes: true });
		return () => {
			observer.disconnect();
			window.removeEventListener("message", message);
		};
	}, [instance]);
	return (
		<iframe
			ref={frame}
			onLoad={async () => {
				const { fonts } = await import("../client/experience-fonts");
				frame.current?.contentWindow?.postMessage({ instance, fonts, theme: theme() }, "*");
			}}
			title={snapshot.definition.title}
			sandbox="allow-scripts"
			referrerPolicy="no-referrer"
			className="min-h-0 w-full flex-1 border-0"
			srcDoc={source}
		/>
	);
}

export function ExperienceView({
	board,
	review,
	disabled,
}: {
	board: ExerciseWorkspace;
	review: (prompt: string) => void;
	disabled: boolean;
}) {
	const { current, pending, attempts, history, instance, notice } = board.state.studio!;
	const act = (action: StudioAction) => board.act({ type: "studio", action });
	const [inspect, view] = useState<ExperienceSnapshot>();
	const past = inspect && (attempts.includes(inspect) || history.includes(inspect)) ? inspect : undefined;
	const migration = pending?.definition ? migrateExperience(current, pending.definition) : undefined;
	const preview =
		pending?.definition && migration
			? {
					definition: pending.definition,
					state: migration.state,
					revision: "preview",
					mode: pending.action === "edit" && current ? current.mode : (pending.mode ?? ("Practice" as const)),
				}
			: undefined;
	const shown: ExperienceSnapshot | undefined = preview ?? past ?? current;
	if (!shown) return null;
	return (
		<>
			{notice && (
				<p role="status" className="px-4 py-2 text-sm">
					{notice}
				</p>
			)}
			{preview && pending && (
				<div className="max-h-[40%] overflow-auto border-b p-3 text-sm">
					<strong>
						{pending.action === "suggest" ? "Suggested exercise" : "Tutor preview"} · {shown.definition.title}
					</strong>
					<p className="my-1">{pending.summary}</p>
					{!!migration?.resets.length && <p className="break-words">Settings to reset · {migration.resets.join(", ")}</p>}
					<div className="board-row">
						<button onClick={() => act({ type: "decline" })}>Decline</button>
						<button
							className="primary"
							onClick={() => {
								view(undefined);
								act({ type: "accept" });
							}}
						>
							{migration?.resets.length ? "Apply and reset" : pending.action === "suggest" ? "Open exercise" : "Apply edit"}
						</button>
					</div>
				</div>
			)}
			{!preview && past && (
				<div className="board-row">
					{attempts.includes(past) ? "Unaided attempt" : "Earlier version"} · Changes here are temporary
					<button onClick={() => view(undefined)}>Back to exercise</button>
				</div>
			)}
			{shown.error && (
				<p className="break-words p-3 text-sm" role="alert">
					{shown.error}
				</p>
			)}
			<ExperienceFrame
				key={preview ? pending!.preview : (past?.revision ?? instance)}
				snapshot={shown}
				receive={preview || past ? undefined : (type, value) => act({ type, instance, value })}
			/>
			{!preview && !past && current && (
				<div className="board-row border-t">
					<button disabled={!history.length} onClick={() => act({ type: "undo" })}>
						Undo
					</button>
					{!!history.length && (
						<select
							className="min-w-0 max-w-36"
							aria-label="Exercise history"
							value=""
							onChange={(e) => view(history[+e.target.value])}
						>
							<option disabled value="">
								History ({history.length})
							</option>
							{history
								.map((item, i) => (
									<option key={item.revision} value={i}>
										{history.length - i} {i === history.length - 1 ? "step" : "steps"} ago · {item.definition.title}
									</option>
								))
								.reverse()}
						</select>
					)}
					{!!attempts.length && (
						<select aria-label="Unaided attempts" value="" onChange={(e) => view(attempts[+e.target.value])}>
							<option disabled value="">
								Attempts ({attempts.length})
							</option>
							{attempts.map((a, i) => (
								<option key={a.revision} value={i}>
									{i + 1} · {a.definition.title}
								</option>
							))}
						</select>
					)}
					<button
						disabled={disabled}
						className="ml-auto"
						onClick={() => review("Give me a hint about the interactive exercise.")}
					>
						{current.mode === "Test" ? "Hint · save test and practice" : "Hint"}
					</button>
					<button
						disabled={disabled}
						onClick={() =>
							review(
								current.error
									? "Repair this interactive exercise and keep my work."
									: "Review my progress in this interactive exercise.",
							)
						}
					>
						{current.error ? "Ask for repair" : "Ask for review"}
					</button>
				</div>
			)}
		</>
	);
}
