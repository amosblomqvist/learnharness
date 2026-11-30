"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CornerDownLeftIcon } from "lucide-react";
import { TopBar } from "@/components/top-bar";
import { StatsBar } from "@/components/stats-bar";
import { Toggle } from "@/components/settings/controls";
import {
	PRACTICE_LIMITS, QUESTION_TYPES, QUESTION_TYPE_LABEL, defaultPracticeConfig,
	type PracticeConfig, type PracticeFile, type PracticeKind, type QuestionType, type TurnUsage,
} from "@/src/core";
import { TopicInput } from "./topic-input";
import { useTopicSuggestions } from "./topic-suggestions";
import { FileDrop, FileRow, NOTES_ACCEPT } from "./file-drop";
import { takePracticeSeed } from "./practice-seed";
import { createPractice } from "./practice-api";
import { SetupDialog } from "@/components/setup-dialog";
import { useModelSetup } from "@/components/setup-cta";
import { PracticeSetupNote, practiceBlocked, useRuntimeStatus } from "@/components/runtime-status";
import type { RuntimeStatus } from "@/src/server/runtime/setup";

const label = "mt-6 mb-2 flex items-baseline justify-between font-ui text-[13px] text-jlt-strong";
const optional = <span className="text-xs text-jlt-faint">Optional</span>;

/** Pure: can Generate run, and if not, why. */
export function generateBlocker(config: Pick<PracticeConfig, "types" | "topics" | "scope">): string | null {
	if (config.types.length === 0) return "Pick at least one";
	if (config.topics.length === 0 && config.scope.length === 0) return "Add a topic or notes";
	return null;
}

function NumberField({ label: name, value, onChange, min, max, suffix, allowEmpty = false, testid }: {
	label: string; value: number | null; onChange: (v: number | null) => void; min: number; max: number; suffix?: string; allowEmpty?: boolean; testid?: string;
}) {
	const [draft, setDraft] = useState(value === null ? "" : String(value));
	useEffect(() => { setDraft(value === null ? "" : String(value)); }, [value]);
	const commit = () => {
		if (!draft.trim() && allowEmpty) { onChange(null); return; }
		const n = Math.round(Number(draft));
		if (!Number.isFinite(n)) { setDraft(value === null ? "" : String(value)); return; }
		onChange(Math.min(max, Math.max(min, n)));
	};
	return (
		<label className="flex w-36 min-w-0 flex-col">
			<span className="mb-2 font-ui text-[13px] text-jlt-strong">{name}</span>
			<span className="flex items-center rounded-sm border border-border bg-jlt-sunk px-2.5 focus-within:border-jlt-faint">
				<input data-testid={testid} inputMode="numeric" value={draft} placeholder={allowEmpty ? "None" : undefined}
					onChange={(e) => setDraft(e.target.value.replace(/[^0-9]/g, ""))} onBlur={commit}
					onKeyDown={(e) => { if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur(); }}
					className="h-9 min-w-0 flex-1 bg-transparent font-mono text-sm text-foreground outline-none placeholder:text-jlt-faint" />
				{suffix && draft && <span className="font-ui text-xs text-jlt-faint">{suffix}</span>}
			</span>
		</label>
	);
}

/** TeX's setup note and the Generate button: Generate waits for a valid form and for TeX. */
export function PracticeGenerateAction({ runtime, blocker, busy, exam, showBlocker = true }: { runtime: RuntimeStatus | null; blocker: string | null; busy: boolean; exam: boolean; showBlocker?: boolean }) {
	return (
		<>
			<PracticeSetupNote status={runtime} />
			<div className="mt-8 flex items-center gap-3">
				<button type="submit" data-testid="practice-generate" disabled={blocker !== null || busy || practiceBlocked(runtime)}
					className="flex h-9 items-center gap-1.5 rounded-sm bg-foreground px-4 font-ui text-sm font-medium text-background transition-[opacity,transform] hover:opacity-90 active:scale-[0.97] disabled:bg-jlt-active disabled:text-jlt-faint">
					{exam ? "Generate exam" : "Generate quiz"}
					<CornerDownLeftIcon className="size-3.5" />
				</button>
				{blocker && showBlocker && <span className="font-ui text-xs text-jlt-faint">{blocker}</span>}
			</div>
		</>
	);
}

export function PracticeCreate() {
	const router = useRouter();
	const suggestions = useTopicSuggestions();
	const [config, setConfig] = useState<PracticeConfig>(() => defaultPracticeConfig("quiz"));
	const [from, setFrom] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const seeded = useRef(false);
	const { configured, zeroKeys } = useModelSetup(true);
	const [setupOpen, setSetupOpen] = useState(false);
	const runtime = useRuntimeStatus();

	useEffect(() => {
		if (seeded.current) return;
		seeded.current = true;
		const seed = takePracticeSeed();
		if (!seed) return;
		setConfig((c) => ({ ...(seed.kind ? defaultPracticeConfig(seed.kind) : c), topics: seed.topics }));
		if (seed.from) setFrom(seed.from);
	}, []);

	const set = <K extends keyof PracticeConfig>(key: K, value: PracticeConfig[K]) => setConfig((c) => ({ ...c, [key]: value }));
	const setKind = (kind: PracticeKind) => setConfig((c) => {
		const d = defaultPracticeConfig(kind);
		return { ...c, kind, problems: d.problems, totalPoints: d.totalPoints, timeLimitMin: d.timeLimitMin };
	});
	const toggleType = (t: QuestionType) => set("types", config.types.includes(t) ? config.types.filter((x) => x !== t) : QUESTION_TYPES.filter((x) => x === t || config.types.includes(x)));
	const blocker = generateBlocker(config);

	const generate = async () => {
		if (blocker || busy || practiceBlocked(runtime)) return;
		if (!configured || zeroKeys) { setSetupOpen(true); return; }
		setBusy(true);
		setError(null);
		try {
			const created = await createPractice(config);
			router.push(`/practice/${created.id}`);
		} catch (e) {
			setBusy(false);
			setError(e instanceof Error ? e.message : "Couldn't start it.");
		}
	};

	const exam = config.kind === "exam";
	const limits = PRACTICE_LIMITS[config.kind];
	return (
		<div className="flex h-dvh flex-col">
			<TopBar>
				<nav aria-label="Breadcrumb" className="flex items-center font-ui text-[13px]">
					<span className="text-jlt-mute">Practice</span>
					<span aria-hidden="true" className="mx-1.5 text-jlt-faint">/</span>
					<span className="font-medium text-foreground">New</span>
				</nav>
			</TopBar>
			<div className="min-h-0 flex-1 overflow-auto">
				<form data-testid="practice-create" className="mx-auto w-full max-w-[40rem] px-8 pt-10 pb-16" onSubmit={(e) => { e.preventDefault(); void generate(); }}>
					<h1 className="mb-6 font-ui text-[26px] font-normal tracking-[-0.5px] text-foreground">New practice</h1>
					<div role="radiogroup" aria-label="Quiz or exam" className="inline-flex rounded-sm border border-border bg-jlt-sunk p-0.5">
						{(["quiz", "exam"] as const).map((k) => (
							<button key={k} type="button" role="radio" aria-checked={config.kind === k} data-testid={`practice-kind-${k}`} onClick={() => setKind(k)}
								className={`rounded-[2px] px-3.5 py-1 font-ui text-[13px] transition-colors ${config.kind === k ? "bg-jlt-active text-foreground" : "text-jlt-mute hover:text-foreground"}`}>
								{k === "quiz" ? "Quiz" : "Exam"}
							</button>
						))}
					</div>

					<div className={label}><span>Topics</span></div>
					<TopicInput topics={config.topics} onChange={(t) => set("topics", t)} suggestions={suggestions} />
					{from && <p className="mt-1.5 font-ui text-xs text-jlt-faint">{`Started from ${from}, so its topics are filled in.`}</p>}

					<div className={label}><span>Scope</span>{optional}</div>
					<div className="flex flex-col gap-1.5">
						{config.scope.map((f) => <FileRow key={f.id} file={f} onRemove={() => set("scope", config.scope.filter((x) => x.id !== f.id))} />)}
						<FileDrop accept={NOTES_ACCEPT} testid="scope-drop" onAdded={(f: PracticeFile) => setConfig((c) => ({ ...c, scope: [...c.scope, f] }))}
							label="Add notes, slides or readings" />
					</div>
					{config.scope.length > 0 && (
						<label className="mt-3 flex cursor-pointer items-center gap-2.5 font-ui text-[13px] text-jlt-strong">
							<Toggle label="Only ask about what these cover, using their notation" checked={config.scopeOnly} onChange={(v) => set("scopeOnly", v)} />
							Only ask about what these cover, using their notation
						</label>
					)}

					<div className={label}>
						<span>Question types</span>
						<span className={`text-xs ${config.types.length === 0 ? "text-foreground" : "text-jlt-faint"}`}>Pick at least one</span>
					</div>
					<div className="flex flex-wrap gap-1.5">
						{QUESTION_TYPES.map((t) => {
							const on = config.types.includes(t);
							return (
								<button key={t} type="button" role="checkbox" aria-checked={on} data-testid={`practice-type-${t}`} onClick={() => toggleType(t)}
									className={`flex items-center gap-2 rounded-md border px-2.5 py-2 font-ui text-[13px] transition-colors ${on ? "border-jlt-mute bg-background text-foreground" : "border-border bg-jlt-sunk text-jlt-strong hover:border-jlt-faint"}`}>
									<span aria-hidden="true" className={`relative size-[15px] shrink-0 rounded-[3px] border-[1.5px] ${on ? "border-foreground bg-foreground" : "border-jlt-faint"}`}>
										{on && <span className="absolute top-[1px] left-[4px] h-2 w-1 rotate-45 border-r-[1.5px] border-b-[1.5px] border-background" />}
									</span>
									{QUESTION_TYPE_LABEL[t]}
								</button>
							);
						})}
					</div>

					<div className={label}><span>Style</span>{optional}</div>
					{config.style
						? <FileRow file={config.style} onRemove={() => set("style", null)} />
						: <FileDrop accept={NOTES_ACCEPT} multiple={false} testid="style-drop" onAdded={(f) => set("style", f)} label="Add a past exam to copy the style of" />}

					<div className={label}><span>Instructions</span>{optional}</div>
					<textarea value={config.instructions} onChange={(e) => set("instructions", e.target.value)} rows={2} aria-label="Instructions"
						placeholder="Focus on derivations, and include one proof"
						className="field-sizing-content min-h-16 w-full resize-none rounded-sm border border-border bg-jlt-sunk px-2.5 py-2 font-ui text-sm text-foreground outline-none placeholder:text-jlt-faint focus:border-jlt-faint" />

					<div className="mt-6 flex gap-3">
						<NumberField label="Problems" testid="practice-problems" value={config.problems} min={limits.problems[0]} max={limits.problems[1]} onChange={(v) => set("problems", v ?? config.problems)} />
						{exam && <NumberField label="Total points" testid="practice-points" value={config.totalPoints} min={PRACTICE_LIMITS.exam.points[0]} max={PRACTICE_LIMITS.exam.points[1]} onChange={(v) => set("totalPoints", v ?? config.totalPoints)} />}
						{exam && <NumberField label="Time limit" testid="practice-minutes" value={config.timeLimitMin} allowEmpty suffix="min" min={PRACTICE_LIMITS.exam.minutes[0]} max={PRACTICE_LIMITS.exam.minutes[1]} onChange={(v) => set("timeLimitMin", v)} />}
					</div>

					{error && <p role="alert" className="mt-4 font-ui text-sm text-error">{error}</p>}
					<PracticeGenerateAction runtime={runtime} blocker={blocker} busy={busy} exam={exam} showBlocker={config.types.length > 0} />
				</form>
			</div>
			<StatsBar turns={[] as TurnUsage[]} />
			<SetupDialog open={setupOpen} onClose={() => setSetupOpen(false)} onDone={() => setSetupOpen(false)} />
		</div>
	);
}
