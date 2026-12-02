"use client";

import { useEffect, useState } from "react";
import { choiceLetter, type InAppAnswer, type PracticeFile, type PracticeSet } from "@/src/core";
import { PaperView } from "./paper-view";
import { FileDrop, FileRow, WORK_ACCEPT } from "./file-drop";
import { MathInline, MathText } from "./math-text";
import { practiceActions, type SetResponse } from "./practice-api";

const quietButton = "rounded-sm border border-border px-3 py-1.5 font-ui text-[13px] text-foreground transition-colors hover:bg-jlt-hover";
const primaryButton = "rounded-sm bg-foreground px-3.5 py-1.5 font-ui text-[13px] font-medium text-background transition-[opacity,transform] hover:opacity-90 active:scale-[0.97] disabled:bg-jlt-active disabled:text-jlt-faint";

/** The typeset set on the left; your work and Grade my work on the right.
 *  "Answer in the app instead" swaps in problem-by-problem answering. */
export function WorkView({ set, elapsed, onChange }: { set: PracticeSet; elapsed: number; onChange: (next: SetResponse) => void }) {
	const sub = set.submission;
	const [inApp, setInApp] = useState(() => !!sub && "answers" in sub);
	const [files, setFiles] = useState<PracticeFile[]>(() => (sub && "files" in sub ? sub.files : []));
	const [error, setError] = useState<string | null>(null);
	const [sending, setSending] = useState(false);
	const grading = set.status === "grading";

	const handIn = async () => {
		if (files.length === 0 || sending || grading) return;
		setSending(true);
		setError(null);
		try { onChange(await practiceActions.handIn(set.id, files)); } catch (e) { setError(e instanceof Error ? e.message : "Couldn't hand it in."); }
		setSending(false);
	};
	const failedGrading = set.status === "failed" && set.error?.during === "grading";

	if (inApp) return <AnswerForm set={set} onChange={onChange} onPaper={() => setInApp(false)} />;
	return (
		<div className="flex min-h-0 flex-1">
			<div className="min-w-0 flex-1 overflow-auto bg-jlt-sunk px-8 py-8">
				<PaperView set={set} />
				<div className="mx-auto mt-4 flex max-w-[44rem] items-center gap-2">
					<a href={`/api/practice/${set.id}/pdf?download=1`} className={quietButton}>Download PDF</a>
					<a href={`/api/practice/${set.id}/tex`} className={quietButton}>Download .tex</a>
					<span className="flex-1" />
					<button type="button" data-testid="answer-in-app" onClick={() => setInApp(true)} disabled={grading}
						className="font-ui text-[13px] text-jlt-mute underline-offset-2 transition-colors hover:text-foreground hover:underline">Answer in the app instead</button>
				</div>
			</div>
			<aside className="flex w-[min(22rem,45vw)] shrink-0 flex-col gap-2 border-l border-border px-4 py-5">
				<h3 className="mb-1 font-ui text-[13px] text-jlt-mute">Your work</h3>
				{files.map((f) => (
					<FileRow key={f.id} file={f} action="Remove" onRemove={grading ? undefined : () => setFiles((list) => list.filter((x) => x.id !== f.id))} />
				))}
				{!grading && (
					<FileDrop accept={WORK_ACCEPT} paste testid="work-drop" onAdded={(f) => setFiles((list) => [...list, f])}
						label={<>Drop a PDF or photos <span className="text-jlt-faint">or paste from the clipboard</span></>} />
				)}
				{error && <p role="alert" className="font-ui text-xs text-error">{error}</p>}
				{failedGrading && <p role="alert" className="font-ui text-xs text-foreground">{set.error?.message}</p>}
				<div className="mt-2 flex items-center gap-3">
					{failedGrading && sub
						? <button type="button" className={primaryButton} onClick={() => void practiceActions.retry(set.id).then(onChange)}>Try again</button>
						: <button type="button" data-testid="grade-work" className={primaryButton} disabled={files.length === 0 || sending || grading} onClick={() => void handIn()}>Grade my work</button>}
					{grading && (
						<span data-testid="grade-progress" className="flex min-w-0 items-baseline gap-2 font-ui text-xs text-jlt-mute">
							<span className="truncate">{set.progress ?? "Grading"}</span>
							<span className="font-mono text-jlt-faint">{`${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}`}</span>
						</span>
					)}
				</div>
			</aside>
		</div>
	);
}

const draftKey = (id: string) => `jlt:practice-answers:${id}`;

function readDraft(id: string): Record<string, InAppAnswer> {
	try { return JSON.parse(window.localStorage.getItem(draftKey(id)) ?? "{}") as Record<string, InAppAnswer>; } catch { return {}; }
}

/** Problem-by-problem answering in the app. Drafts survive a reload. */
function AnswerForm({ set, onChange, onPaper }: { set: PracticeSet; onChange: (next: SetResponse) => void; onPaper: () => void }) {
	const sub = set.submission;
	const [answers, setAnswers] = useState<Record<string, InAppAnswer>>(() => (sub && "answers" in sub ? sub.answers : {}));
	const [error, setError] = useState<string | null>(null);
	const [sending, setSending] = useState(false);
	const grading = set.status === "grading";
	useEffect(() => { if (!(sub && "answers" in sub)) setAnswers(readDraft(set.id)); }, [set.id, sub]);
	useEffect(() => { try { window.localStorage.setItem(draftKey(set.id), JSON.stringify(answers)); } catch { /* convenience only */ } }, [answers, set.id]);
	const put = (n: number, a: InAppAnswer) => setAnswers((prev) => ({ ...prev, [String(n)]: a }));
	const answered = set.problems.filter((p) => { const a = answers[String(p.n)]; return (a?.choices?.length ?? 0) > 0 || !!a?.text?.trim(); }).length;

	const submit = async () => {
		if (sending || grading) return;
		setSending(true);
		setError(null);
		try { onChange(await practiceActions.answer(set.id, answers)); } catch (e) { setError(e instanceof Error ? e.message : "Couldn't hand it in."); }
		setSending(false);
	};

	return (
		<div className="min-w-0 flex-1 overflow-auto">
			<div className="mx-auto w-full max-w-[44rem] px-8 py-8">
				<div className="mb-6 flex items-baseline justify-between">
					<p className="font-ui text-[13px] text-jlt-mute">{`${answered} of ${set.problems.length} answered`}</p>
					<button type="button" onClick={onPaper} disabled={grading} className="font-ui text-[13px] text-jlt-mute underline-offset-2 hover:text-foreground hover:underline">Work on paper instead</button>
				</div>
				{set.problems.map((p) => {
					const a = answers[String(p.n)] ?? {};
					return (
						<section key={p.n} data-testid="answer-problem" className="mb-8">
							<div className="mb-2 flex items-baseline justify-between font-ui text-xs text-jlt-mute">
								<span>{`Question ${p.n}`}</span>
								{set.kind === "exam" && <span>{`${p.points} ${p.points === 1 ? "point" : "points"}`}</span>}
							</div>
							<MathText text={p.statement} className="mb-3 font-prose text-[17px] leading-7 text-foreground" />
							{p.choices ? (
								<div role={p.type === "mc" ? "radiogroup" : "group"} aria-label={`Question ${p.n} options`} className="flex flex-col gap-1.5">
									{p.type === "multi" && <p className="mb-0.5 font-ui text-xs text-jlt-mute">Select all that apply.</p>}
									{p.choices.map((c, i) => {
										const on = a.choices?.includes(i) ?? false;
										return (
											<button key={i} type="button" role={p.type === "mc" ? "radio" : "checkbox"} aria-checked={on} disabled={grading}
												onClick={() => put(p.n, { choices: p.type === "mc" ? [i] : on ? (a.choices ?? []).filter((x) => x !== i) : [...(a.choices ?? []), i].sort() })}
												className={`flex items-baseline gap-3 rounded-md border px-3 py-2 text-left transition-colors ${on ? "border-jlt-mute bg-jlt-active" : "border-border bg-jlt-sunk hover:border-jlt-faint"}`}>
												<span className="font-mono text-xs text-jlt-mute">{choiceLetter(i)}</span>
												<MathInline text={c} className="font-prose text-[16px] text-foreground" />
											</button>
										);
									})}
								</div>
							) : (
								<>
									<textarea value={a.text ?? ""} disabled={grading} aria-label={`Answer to question ${p.n}`}
										onChange={(e) => put(p.n, { text: e.target.value })}
										rows={p.type === "free" ? 6 : 1}
										placeholder={p.type === "free" ? "Your answer. Write math as $x^2$." : "Your answer"}
										className="field-sizing-content w-full resize-none rounded-sm border border-border bg-jlt-sunk px-3 py-2 font-ui text-sm text-foreground outline-none placeholder:text-jlt-faint focus:border-jlt-faint" />
									{a.text?.includes("$") && <MathText text={a.text} className="mt-2 border-l border-border pl-3 font-prose text-[15px] text-jlt-strong" />}
								</>
							)}
						</section>
					);
				})}
				{error && <p role="alert" className="mb-3 font-ui text-sm text-error">{error}</p>}
				<div className="flex items-center gap-3">
					<button type="button" data-testid="grade-answers" className={primaryButton} disabled={sending || grading || answered === 0} onClick={() => void submit()}>Grade my answers</button>
					{grading && <span className="font-ui text-xs text-jlt-mute">{set.progress ?? "Grading"}</span>}
				</div>
			</div>
		</div>
	);
}
