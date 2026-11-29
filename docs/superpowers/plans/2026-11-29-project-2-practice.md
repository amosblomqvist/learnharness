# Project 2: quizzes and exams — implementation plan

**Spec:** `docs/superpowers/specs/2026-11-29-interface-overhaul-design.md` §9 and the mockup `…-mockups/practice.html`. The owner said "Build" without further questions; every judgment call goes in `docs/superpowers/decisions.md` (58 onward).

**Goal:** Create → Work → Results for quizzes and exams: model-written problems, a typeset PDF and .tex, grading of an uploaded scan or GoodNotes export (or answers typed in the app), and results that link back to the knowledge graph.

## Architecture

- **A practice set is its own record, not a chat.** `data/practice/<id>/` holds `set.json`, `set.tex`, `set.pdf`, `files/` (uploads) and `pages/` (rendered page images). Staged uploads live in `data/practice/uploads/<fileId>/` until Generate or Grade claims them.
- **Engine use, no new roles.** The problem writer and the grader run through `runSubmitAgent` with engines resolved the same way the chat handler does (`resolveRoleSpec` → `piEngineForSpec`): the writer and the grader on the `teacher` role (Main slot), the page reader on the `pdfReader` role (Vision slot). Usage is folded per run with `accumulateJobUsage`, priced with `callCost`.
- **Math text, not raw LaTeX.** Problems and solutions are prose with `$…$` and `$$…$$` math and nothing else. The app renders that with KaTeX; `practiceTex` escapes the prose and keeps the math for `pdflatex`. One repair round sends a failing compile log back to the writer.
- **Grading a scan is two passes.** First a Vision call per page transcribes the work and boxes each problem ("Reading page 3 of 4"); then one Main call grades every problem against the key and the solution steps. Multiple choice and select-all typed in the app are scored locally.
- **Long work runs in the server process**, single-flight per set on `globalThis` (the `jobs.ts` lesson). The client polls `GET /api/practice/[id]` while status is `generating` or `grading`. A set found mid-run after a restart is marked failed with "Interrupted".

## Files

| Area | Files |
|---|---|
| Core (pure) | `src/core/practice.ts` (types, points, scoring, TeX, validation) |
| Store | `src/store/practice.ts`, `config.ts` (`PRACTICE_DIR`) |
| Agents | `src/agent/practice/writer.ts`, `src/agent/practice/grader.ts` |
| Server | `src/server/practice.ts` (create, generate, compile, read pages, grade, retake), `src/server/latex.ts` (find and run latexmk) |
| Routes | `app/api/practice/route.ts` (list, create), `[id]/route.ts` (get, rename, start timer, delete), `[id]/work`, `[id]/answers`, `[id]/retry`, `[id]/retake`, `[id]/pdf`, `[id]/tex`, `[id]/pages/[file]/[page]`, `uploads/route.ts` |
| Screens | `app/practice/new/page.tsx`, `app/practice/[id]/page.tsx`, `components/practice/*` (create form, topic chips, file drop, paper view, work panel, in-app answers, results, timer, client API, seed handoff) |
| Entry points | sidebar "Practice" door and Practice section, home Learn/Practice switch, palette Practice group, graph claim/group panel buttons, `/graph?claim=` deep link, Usage page rows |

## Tasks

1. **Core.** Types (`PracticeSet`, `PracticeProblem`, `PracticeConfig`, `PracticeResults`), `distributePoints`, `scoreChoice` (MC exact; select-all = max(0, right − wrong) / correct), `scoreTone`, `practiceTex`, `escapeTexText`, `validateProblems`, `practiceSummary`. Tests first.
2. **Store + LaTeX.** Atomic JSON writes, list/read/delete, staged uploads (PDF, PNG, JPEG, TXT, MD, TEX; 40 MB cap), `findLatexmk` (PATH, `/Library/TeX/texbin`, `/usr/local/bin`, `/opt/homebrew/bin`), `compileTex` with a 60 s timeout returning the log's first error lines.
3. **Agents.** Writer: submit schema + semantic validation (count, types, points sum, MC exactly one right, claim ids known); prompt built from topics, linked claims, scope text (cap 60k chars), "only what these cover" rule, style exam text (cap 20k), instructions. Reader: one page image → items with problem number, transcription, box. Grader: all problems + transcriptions/typed answers → score, where it went wrong, missed step.
4. **Server + routes.** Orchestration with injectable deps (tests run fake agents and a fake compiler), page rendering through `getHeadless().renderPdfPages`, the routes above.
5. **Create screen + entry points.** Topic chips with graph suggestions (subdisciplines with counts, claims, lesson steps, "Not in your graph yet, add as written"), Scope, Question types (Generate disabled with none), Style, Instructions, counts. Seeds arrive through a sessionStorage handoff from home, graph and palette.
6. **Work screen.** Paper view of the set (Concrete + KaTeX) with Download PDF / Download .tex, the work panel (drop, paste, Replace, Grade my work, progress), "Answer in the app instead", exam timer in the title bar.
7. **Results screen.** Score, question list (green full marks, red zero), per question: your work cropped from the page image, Where it went wrong, numbered Solution with the missed step marked, Tests these claims, Review these claims, Ask about this question; Review what I missed, Retake similar.
8. **Integration + fix.** Sidebar/palette/home/Usage, `/graph?claim=`, the field backfill engine fix, decisions, full verification (typecheck, lint, tests, build) and one live quiz through Claude Code.

## Review focus

- A compile failure the repair round cannot fix: the set fails with the log line, and **Try again** regenerates.
- A scan where a problem is missing or unreadable: the grader scores it 0 with "Not found in your work", never skips it.
- A restart mid-generation: the set shows "Interrupted" with **Try again**, not a forever spinner.
- No Vision model, or a Vision model without image input: Grade my work explains which slot to set; in-app answering still works.
- Huge uploads: the scope text cap keeps the writer prompt bounded; pages beyond 30 are refused with a message.

## Result

Built as planned on branch `practice`. Verified live with Claude Code (Opus writing and grading, Sonnet reading pages): a four-problem quiz on Bayes' rule with one of each question type and correct keys, typeset to PDF; typed answers graded 2/4 with specific feedback and missed steps; a one-page PDF of written answers read, located and graded 4/4, with each answer cropped from the page in results. Decisions 58–73.
