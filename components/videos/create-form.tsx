"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { XIcon } from "lucide-react";
import { TopBar } from "@/components/top-bar";
import { StatsBar } from "@/components/stats-bar";
import { Toggle } from "@/components/settings/controls";
import { SetupDialog } from "@/components/setup-dialog";
import { useModelSetup } from "@/components/setup-cta";
import { FileDrop, FileRow } from "@/components/practice/file-drop";
import { matchSuggestions, useTopicSuggestions, type TopicSuggestion } from "@/components/practice/topic-suggestions";
import { LENGTH_PRESETS, VIDEO_VOICES, VOICE_LABEL, allocation, cloneVoiceId, wordTarget, type ChatListItem, type TurnUsage, type VideoFile, type VideoKind, type VideoSettings, type VideoSource, type VideoVoice, type VoiceSummary } from "@/src/core";
import { createButtonLabel } from "./video-view-model";
import { takeVideoSeed } from "./video-seed";
import type { RuntimeStatus } from "@/src/server/runtime/setup";
import { VideoSetupNote, useRuntimeStatus, videosBlocked } from "@/components/runtime-status";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { createVideo, uploadVideoFile, useVoices } from "./video-api";

const label = "mt-6 mb-2 flex items-baseline justify-between font-ui text-[13px] text-jlt-strong";
const NOTES_ACCEPT = ".pdf,.pptx,.tex,.md,.markdown,.txt,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation";

type Suggestion = { source: VideoSource; meta: string };

/** Lessons (by chat) plus fields, subfields and claims from the graph. */
function useSourceSuggestions(): Suggestion[] {
	const graph = useTopicSuggestions();
	const [lessons, setLessons] = useState<ChatListItem[]>([]);
	useEffect(() => {
		fetch("/api/chats", { cache: "no-store" }).then((r) => r.json() as Promise<{ chats: ChatListItem[] }>).then((d) => setLessons(d.chats.filter((c) => c.kind !== "practice"))).catch(() => {});
	}, []);
	return useMemo(() => [
		...lessons.map((c) => ({ source: { kind: "lesson" as const, label: c.title, chatId: c.id }, meta: "Lesson" })),
		...graph.filter((g: TopicSuggestion) => !g.meta.startsWith("Lesson")).map((g) => ({ source: { kind: "claims" as const, label: g.label, claimIds: g.claimIds }, meta: g.meta })),
	], [graph, lessons]);
}

function SourceInput({ sources, onChange, suggestions }: { sources: VideoSource[]; onChange: (s: VideoSource[]) => void; suggestions: Suggestion[] }) {
	const [query, setQuery] = useState("");
	const [active, setActive] = useState(0);
	const [open, setOpen] = useState(false);
	const inputRef = useRef<HTMLInputElement>(null);
	const chips = sources.filter((s) => s.kind !== "file");
	const matches = useMemo(() => {
		const topicLike = suggestions.map((s) => ({ label: s.source.label, meta: s.meta, claimIds: [], s }));
		return matchSuggestions(topicLike, query, chips.map((c) => c.label), 6).map((m) => (m as unknown as { s: Suggestion }).s);
	}, [suggestions, query, chips]);
	const add = (s: Suggestion | undefined) => {
		if (!s) return;
		onChange([...sources, s.source]);
		setQuery("");
		setActive(0);
	};
	return (
		<div className="relative">
			<div onClick={() => inputRef.current?.focus()} className="flex min-h-10 flex-wrap items-center gap-1 rounded-sm border border-border bg-jlt-sunk px-2 py-1.5 focus-within:border-jlt-faint">
				{chips.map((c, i) => (
					<span key={`${c.label}:${i}`} data-testid="video-source-chip" className="inline-flex max-w-full items-center gap-1.5 rounded-sm bg-jlt-active py-0.5 pr-1 pl-2 font-ui text-[13px] text-foreground">
						<span className="truncate">{c.label}</span>
						<span className="text-[11.5px] text-jlt-faint">{c.kind === "lesson" ? "Lesson" : "Claims"}</span>
						<button type="button" aria-label={`Remove ${c.label}`} onClick={(e) => { e.stopPropagation(); onChange(sources.filter((x) => x !== c)); }} className="flex size-4 items-center justify-center rounded-sm text-jlt-mute hover:text-foreground"><XIcon className="size-3" /></button>
					</span>
				))}
				<input ref={inputRef} value={query} aria-label="Make it from" placeholder={chips.length ? "Add more" : "A lesson, a field or a claim"}
					onChange={(e) => { setQuery(e.target.value); setActive(0); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => window.setTimeout(() => setOpen(false), 100)}
					onKeyDown={(e) => {
						if (e.key === "ArrowDown" && matches.length) { e.preventDefault(); setActive((a) => Math.min(a + 1, matches.length - 1)); }
						else if (e.key === "ArrowUp" && matches.length) { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
						else if (e.key === "Enter" && matches.length) { e.preventDefault(); add(matches[active]); }
						else if (e.key === "Backspace" && !query && chips.length) onChange(sources.filter((x) => x !== chips.at(-1)));
					}}
					className="min-w-32 flex-1 bg-transparent py-0.5 font-ui text-sm text-foreground outline-none placeholder:text-jlt-faint" />
			</div>
			{open && matches.length > 0 && (
				<div role="listbox" aria-label="Suggestions" className="lh-pop absolute top-full right-0 left-0 z-30 mt-1 flex flex-col gap-0.5 rounded-md border bg-card p-1">
					{matches.map((m, i) => (
						<button key={`${m.source.label}:${m.meta}`} type="button" role="option" aria-selected={i === active} onMouseDown={(e) => { e.preventDefault(); add(m); }} onMouseEnter={() => setActive(i)}
							className={`flex items-baseline justify-between gap-3 rounded-sm px-2 py-1.5 text-left font-ui text-[13px] ${i === active ? "bg-jlt-active text-foreground" : "text-jlt-strong"}`}>
							<span className="min-w-0 truncate">{m.source.label}</span><span className="shrink-0 text-xs text-jlt-faint">{m.meta}</span>
						</button>
					))}
				</div>
			)}
		</div>
	);
}

const pick = (on: boolean) => `rounded-md border px-3 py-1.5 font-ui text-[13px] transition-colors ${on ? "border-jlt-mute bg-background text-foreground" : "border-border bg-jlt-sunk text-jlt-strong hover:border-jlt-faint"}`;

/** The Voice row: Kokoro's two voices, then each saved voice by name (usable once the voice tools
 *  are ready; until then `Set up…` opens Settings → Voice), or a muted `Your voice` that opens it
 *  when there are none. Cloned voices only show where they can run. */
export function VoicePicker({ value, onChange, voices, runtime }: { value: VideoVoice; onChange: (v: VideoVoice) => void; voices: VoiceSummary[] | null; runtime: RuntimeStatus | null }) {
	const { open } = useSettingsDialog();
	const clones = runtime && runtime.stage.voice !== "unavailable" ? voices : null;
	const ready = runtime?.stage.voice === "ready";
	return (
		<div className="flex flex-wrap items-center gap-1.5">
			<div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Voice">
				{VIDEO_VOICES.map((v) => <button key={v} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)} className={pick(value === v)}>{VOICE_LABEL[v]}</button>)}
				{clones?.map((v) => {
					const id: VideoVoice = `clone:${v.id}`;
					return <button key={id} type="button" role="radio" aria-checked={value === id} disabled={!ready} onClick={() => onChange(id)} className={`${pick(value === id)} disabled:opacity-50`}>{v.name}</button>;
				})}
			</div>
			{clones && clones.length > 0 && !ready && <button type="button" onClick={() => open("voice")} className="px-1 font-ui text-[13px] text-jlt-mute underline underline-offset-2 hover:text-foreground">Set up…</button>}
			{clones && clones.length === 0 && <button type="button" onClick={() => open("voice")} className="rounded-md border border-border bg-jlt-sunk px-3 py-1.5 font-ui text-[13px] text-jlt-faint transition-colors hover:border-jlt-faint hover:text-jlt-mute">Your voice</button>}
		</div>
	);
}

/** The setup note and the Create button: Create waits for sources and for Videos' setup. */
export function VideoCreateAction({ runtime, hasSources, busy, label, hint }: { runtime: RuntimeStatus | null; hasSources: boolean; busy: boolean; label: string; hint: string }) {
	return (
		<>
			<VideoSetupNote status={runtime} />
			<div className="mt-8 flex items-center justify-end gap-3">
				<span className="font-ui text-xs text-jlt-faint">{hint}</span>
				<button type="submit" data-testid="video-go" disabled={!hasSources || videosBlocked(runtime) || busy}
					className="h-9 rounded-sm bg-foreground px-4 font-ui text-sm font-medium text-background transition-[opacity,transform] hover:opacity-90 active:scale-[0.97] disabled:bg-jlt-active disabled:text-jlt-faint">
					{label}
				</button>
			</div>
		</>
	);
}

export function VideoCreate() {
	const router = useRouter();
	const suggestions = useSourceSuggestions();
	const { configured, zeroKeys } = useModelSetup(true);
	const [setupOpen, setSetupOpen] = useState(false);
	const runtime = useRuntimeStatus();
	const voices = useVoices();
	const [s, setS] = useState<VideoSettings>({ kind: "full", sources: [], minutes: 12, voice: "am_puck", review: true, concept: "" });
	const [from, setFrom] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const seeded = useRef(false);
	useEffect(() => {
		if (seeded.current) return;
		seeded.current = true;
		const seed = takeVideoSeed();
		if (!seed) return;
		setS((c) => ({ ...c, ...(seed.kind ? { kind: seed.kind } : {}), sources: seed.sources }));
		if (seed.from) setFrom(seed.from);
	}, []);
	const set = <K extends keyof VideoSettings>(k: K, v: VideoSettings[K]) => setS((c) => ({ ...c, [k]: v }));
	// A picked cloned voice that was deleted, or whose tools aren't ready, falls back to Kokoro.
	const clone = cloneVoiceId(s.voice);
	const voice: VideoVoice = clone && (runtime?.stage.voice !== "ready" || !voices?.some((v) => v.id === clone)) ? "am_puck" : s.voice;
	const settings: VideoSettings = { ...s, voice };
	const files = s.sources.filter((x) => x.kind === "file");
	const a = allocation(s.minutes);
	const blocked = s.sources.length === 0 || videosBlocked(runtime);
	const go = async () => {
		if (blocked || busy) return;
		if (!configured || zeroKeys) { setSetupOpen(true); return; }
		setBusy(true);
		setError(null);
		try { router.push(`/videos/${(await createVideo(settings)).id}`); } catch (e) { setBusy(false); setError(e instanceof Error ? e.message : "Couldn't start it."); }
	};
	const kind = (k: VideoKind) => set("kind", k);
	return (
		<div className="flex h-dvh flex-col">
			<TopBar>
				<nav aria-label="Breadcrumb" className="flex items-center font-ui text-[13px]"><span className="text-jlt-mute">Videos</span><span aria-hidden="true" className="mx-1.5 text-jlt-faint">/</span><span className="font-medium text-foreground">New</span></nav>
			</TopBar>
			<div className="min-h-0 flex-1 overflow-auto">
				<form data-testid="video-create" className="mx-auto w-full max-w-[40rem] px-8 pt-10 pb-16" onSubmit={(e) => { e.preventDefault(); void go(); }}>
					<h1 className="mb-6 font-ui text-[26px] font-normal tracking-[-0.5px] text-foreground">New video</h1>
					<div role="radiogroup" aria-label="Full video or short" className="inline-flex rounded-sm border border-border bg-jlt-sunk p-0.5">
						{(["full", "short"] as const).map((k) => (
							<button key={k} type="button" role="radio" aria-checked={s.kind === k} onClick={() => kind(k)}
								className={`rounded-[2px] px-3.5 py-1 font-ui text-[13px] transition-colors ${s.kind === k ? "bg-jlt-active text-foreground" : "text-jlt-mute hover:text-foreground"}`}>{k === "full" ? "Full video" : "Short"}</button>
						))}
					</div>

					<div className={label}><span>From</span><span className="text-xs text-jlt-faint">A lesson, fields or claims, or your notes</span></div>
					<SourceInput sources={s.sources} onChange={(x) => set("sources", x)} suggestions={suggestions} />
					{from && <p className="mt-1.5 font-ui text-xs text-jlt-faint">{`Started from ${from}, so it's filled in.`}</p>}
					<div className="mt-2 flex flex-col gap-1.5">
						{files.map((f) => <FileRow key={f.file!.id} file={f.file!} onRemove={() => set("sources", s.sources.filter((x) => x !== f))} />)}
						<FileDrop<VideoFile> accept={NOTES_ACCEPT} upload={uploadVideoFile} onAdded={(file) => setS((c) => ({ ...c, sources: [...c.sources, { kind: "file", label: file.name, file }] }))}
							label="Add notes, slides or a paper (.pdf, .pptx, .tex, .md)" />
					</div>

					{s.kind === "full" ? (
						<>
							<div className={label}><span>Length</span></div>
							<div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Length">
								{LENGTH_PRESETS.map((m) => <button key={m} type="button" role="radio" aria-checked={s.minutes === m} onClick={() => set("minutes", m)} className={pick(s.minutes === m)}>{`${m} min`}</button>)}
							</div>
							<p className="mt-2 font-ui text-[12.5px] text-jlt-mute"><b className="font-medium text-jlt-strong">{`~${s.minutes} min:`}</b>{` ${a.motivation} motivation → ${a.concepts} concepts → ${a.example} worked example → ${a.wrap} wrap. About ${wordTarget(settings).toLocaleString()} words.`}</p>
							<p className="mt-1 font-ui text-xs text-jlt-faint">1080p at 30 fps, captions burned in, .srt alongside.</p>
						</>
					) : (
						<>
							<p className="mt-5 rounded-md border border-border bg-jlt-sunk px-3 py-2.5 font-ui text-[13px] text-jlt-strong">About a minute, vertical (1080×1920 at 30 fps), captions burned in, ending in a rewind loop. One idea, built up with its math.</p>
							<div className={label}><span>Concept</span><span className="text-xs text-jlt-faint">Optional: otherwise the most exam-relevant one</span></div>
							<input value={s.concept} onChange={(e) => set("concept", e.target.value)} aria-label="Concept"
								className="h-9 w-full rounded-sm border border-border bg-jlt-sunk px-2.5 font-ui text-sm text-foreground outline-none placeholder:text-jlt-faint focus:border-jlt-faint" placeholder="Why the step size decides whether gradient descent converges" />
						</>
					)}

					<div className={label}><span>Voice</span></div>
					<VoicePicker value={voice} onChange={(v) => set("voice", v)} voices={voices} runtime={runtime} />

					<label className="mt-5 flex cursor-pointer items-center gap-2.5 font-ui text-[13px] text-jlt-strong">
						<Toggle label="Let me review the script before it renders" checked={s.review} onChange={(v) => set("review", v)} />
						Let me review the script before it renders
					</label>
					<p className="mt-1.5 font-ui text-xs text-jlt-faint">{s.review ? "You'll see the outline and every line of narration, and can edit them before anything renders." : "It writes, checks and renders on its own. You can still read the script on the video page."}</p>

					{error && <p role="alert" className="mt-4 font-ui text-sm text-error">{error}</p>}
					<VideoCreateAction runtime={runtime} hasSources={s.sources.length > 0} busy={busy} label={createButtonLabel(s.review, s.kind)} hint={s.kind === "short" ? "About 8 minutes in all" : `Writing ~3 min, then rendering ~${Math.round(s.minutes * 3.3)} min`} />
				</form>
			</div>
			<StatsBar turns={[] as TurnUsage[]} />
			<SetupDialog open={setupOpen} onClose={() => setSetupOpen(false)} onDone={() => setSetupOpen(false)} />
		</div>
	);
}
