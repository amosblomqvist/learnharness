# Just Learn Things: videos (project 3)

Mockup: `2026-11-29-videos-mockups/videos.html` (approved). Source of truth for *how videos are made*: the owner's `/notes-to-video` skill (`~/.claude/skills/notes-to-video/SKILL.md`) and its helper package `video_utils` (identical copy in `~/tools/video_utils`).

## 1. Intent

Third and last of the fork's projects (after the interface overhaul and quizzes/exams). The owner already makes 3Blue1Brown-style explainer videos and vertical shorts from their notes with `/notes-to-video` in Claude Code. They want the same thing inside Just Learn Things: start a video from a lesson, from fields or claims in the knowledge graph, or from uploaded notes, and get the same result the skill gives, without leaving the app.

**The video rules are the skill's, verbatim in spirit:** concepts first, then a worked example; narration "like explaining to a friend", every number said with its meaning; numbers checked in Python; cue markers that sync animation to narration; the anti-overlap and motion-polish rules; the layout validator must pass; shorts follow the owner's short format (one real-world application with its math, one continuous visualization, a header that tracks each step, rewind loop, burned-in word captions, 55–59 s).

## 2. Goals, non-goals, anti-goals

**Goals**
- Full landscape explainers and vertical shorts, made by the app.
- The skill's mandatory check-in becomes a create form (resolution and frame rate, length with the skill's time split, captions, voice).
- The owner chooses per video whether to approve the script before rendering or let it run to the end unattended.
- A video page: player, chapters (one per scene), a transcript that follows playback, downloads, the claims it covers.

**Non-goals**
- Uploading to Instagram, YouTube or TikTok.
- Series or multi-part videos; editing animations by hand in the app.
- GPU or remote rendering (`remote_render.py` stays a skill-only tool).
- Recreating `video_utils` in TypeScript.

**Anti-goals** (failure even if it technically works)
- Videos visibly worse than the skill's: overlapping text, boring lecturer narration, unchecked numbers, drift between voice and picture.
- An app that freezes or forgets a 40-minute render on restart.
- Model-written code getting access to anything beyond its own video folder and what rendering needs to read (enforced by a macOS sandbox, 5.2).

## 3. Constraints

- **Engine boundary (fork rule):** new code goes in new files; engine edits stay minimal and are logged.
- **Toolchain on the owner's Mac (already installed):** `~/tools/.venv` (Python 3.12, Manim 0.22.1, Kokoro), `~/tools/.venv-fish` (Fish S2-Pro clone, optional), `~/tools/video_utils`, `~/tools/voices`, ffmpeg (Homebrew) and `imageio-ffmpeg` for caption burning, MacTeX. The app finds them at `~/tools` (override with `LH_VIDEO_TOOLS`) and explains what's missing when they aren't there, like dictation does for `uv`.
- **Models:** the writer and the scene coder use the Main slot; screenshot review uses the Vision slot. Default is Claude (Claude Code), per decision 56.
- **Long jobs:** generation runs in the server process, single-flight per video, on `globalThis`; every step's output is on disk, so a failed or interrupted video resumes from its last finished step.
- **Never read or write LearnHarness's data folders** (standing rule). Videos live in `data/videos/`.
- Design system as everywhere: `jlt-*` tokens, sentence case, no decorative dots or shadows, green/red only for right/wrong.

## 4. Approaches considered

1. **Claude Code runs the actual skill.** Faithful by construction and free of drift, but Claude Code would run unattended with write and shell permission.
2. **Rebuild the pipeline in the app (chosen by the owner).** The app's own agents, with a small fixed set of tools, do the parts that need judgment (script, scene code, fixing layout); the server does the mechanical parts by calling the same `video_utils` Python the skill uses. Works with any model and is easier to control; the cost is keeping its prompts in step with the skill.
3. (Dropped) **Port `video_utils` to TypeScript.** Thousands of lines of Manim-adjacent Python with no gain.

## 5. How it works (decided)

### 5.1 Pipeline (one video)

Steps run in order; each writes its result into the video's folder and records itself in `video.json`.

| # | Step | Who | Output |
|---|---|---|---|
| 1 | **Sources** | server | Lesson → its Markdown transcript; claims/fields → statements and the chains between them; PDF → text (`pdfExtract`); `.pptx` → `extract_pptx.py` (`slides.md`, pictures, renders); `.tex`/`.md` → text |
| 2 | **Script** | writer agent (Main) | Plan (Concept part and Example part as separate sections), narration with `{CUE}` markers per scene/segment, an "on screen" note per segment, the Python-checked example numbers, the claim ids covered, a title and a slug |
| 3 | **Review** (if on) | owner | Edits lines, or asks for changes (writer runs again with the feedback); presses Render |
| 4 | **Narration audio** | server | `video_utils.tts.generate_and_save(SCENES, audio_dir, short=…, voice=…)` → per-scene audio + `durations.json` with cue times. Kokoro in `~/tools/.venv`; Fish in `~/tools/.venv-fish` |
| 5 | **Animation code** | scene coder agent (Main) | `src/video_<slug>.py` written against the real `durations.json` with the skill's helpers (`make_sync_helpers`, `CText`, `park`, `pop_in`, `stagger`, `header_to`, `vertical()` …) |
| 6 | **Layout check** | coder + server | `validate_scenes.py` fast check until `0 issues`, then `--screenshots`; the Vision model reads every PNG and reports layout problems; the coder fixes and re-checks |
| 7 | **Render** | server | `python -m manim render -qh --fps 24 --disable_caching` per scene, `cwd` = the intermediate folder; shorts use `vertical()` (1080×1920 @ 30). A render error goes back to the coder for that scene (up to 2 rounds) |
| 8 | **Join** | server | Mux each scene with its audio, concatenate (`ffmpeg`); shorts: `add_rewind(…, duration=1.2)` then mux with `apad` + `-shortest`, cover frame at ~1 s |
| 9 | **Captions** | server | Full: `generate_srt` (+ `burn_captions` when asked); shorts: `generate_ass_words` + `burn_captions`, plus `.srt` |

**Order differs from the skill in one place:** audio (step 4) comes before the scene code (step 5), so the coder and the validator work with real cue times. The skill allows either order; with an agent writing code, real timings are strictly better.

**Calibration (skill Step 2a):** the writer gets a word target = minutes × the voice's WPM from the skill's table (Kokoro 150–165, Fish ~165; shorts 150–160 words). After step 4 the server compares the audio length to the target; off by more than 15 % sends the script back to the writer once with the measured WPM, then regenerates the audio from scratch (never appends).

### 5.2 Agents and their tools

Both agents run on `runSubagent` with an explicit engine (Main slot). Their system prompts are the skill's rules, condensed, and kept in the repo next to the agents. **The writer's prompt carries the narration rules and Video Structure verbatim**, because narration quality is the owner's top rule.

- **Writer** — tools: `run_python(code)` (for the example's numbers; output goes into the plan), `submit_script(…)`. Validation at submit: word count within ±15 % of the target; full-video segments 60–100 words and 3–5 per scene; short segments 20–50 words and the total ≤ 160 words; cue names `[A-Z0-9_]+`, unique per segment; claim ids from the list given.
- **Scene coder** — tools: `write_scene_file(code)` (only `src/video_<slug>.py`), `list_assets()` and `crop_pdf_figure(file, page, clip)` (figures from a source PDF into `assets/`, the skill's Step 1a), `validate()` (fast check output), `screenshots()` (the review PNGs, read by the Vision model, whose findings come back as text), `render_check(scene)` (a 480p render of one scene to catch runtime errors), `submit()` (only accepted after `validate()` reported 0 issues).

**Model-written code runs in a macOS sandbox (owner's decision).** `run_python`, the validator (it imports the scene file) and Manim renders all run through `sandbox-exec` with a profile written for this project:
- writes only to the video's folder and a per-run temp folder;
- no network;
- reads only what rendering needs: `~/tools`, the Python install, TeX (`/Library/TeX`, `/usr/local/texlive`), fonts, the Hugging Face and spaCy caches, system libraries, and the video's folder;
- the environment is stripped of every API key and auth variable, and each run has a timeout.

The server's own fixed `video_utils` calls (speech, joining, captions, rewind) run outside the sandbox: they are not model-written, and Kokoro may need the network for its first-run download. There is no general shell tool. If the sandbox blocks something rendering legitimately needs, the run fails with the denied path in the error so the profile can be widened.

### 5.3 Data

`data/videos/<id>/` follows the skill's project layout:

```
video.json                       # the record (below)
intermediate/
  src/ video_<slug>.py · assets/<slug>/
  audio/video_<slug>/            # per-scene audio + durations.json
  media/ · review/ · output/     # manim cache, validator screenshots, per-scene muxed MP4s
  plan_<slug>.md · script.json
final/ <slug>.mp4 · <slug>.srt · <slug>_captioned.mp4 · <slug>_short.mp4 · <slug>_cover.png
```

`video.json`: id, title, slug, kind (`full`|`short`), settings (sources, length, resolution/fps, captions, voice, review on/off, concept for shorts), status (`writing` | `review` | `queued` | `making` | `ready` | `failed` | `stopped`), the current step and its progress line, per-step timings, error (message + step), the script (scenes → segments with narration, on-screen note, word count, estimated seconds), claims covered, chapters (scene titles + start times from `durations.json`), usage per agent, models used, and `parent` (the full video a short was made from).

### 5.4 Screens (as in the mockup)

- **Create** (`/videos/new`): Full video / Short; **From** (chips for a lesson, fields, claims; files: .pdf .pptx .tex .md); Full: length (presets 5, 8, 12, 15, 20, 25, 30 min, with the skill's split shown: ~15 % motivation, concepts, ~33 % worked example, 1 min wrap, and the word target), resolution and frame rate (1080p 24 · 1440p 30 · 4K 60), captions (Soft .srt · Burned in · Both); Short: the one-line defaults and an optional concept; **Voice** (Kokoro male `am_puck`, the default; Kokoro female `af_heart`; **Your voice clone** only when the Fish venv and `voices/myvoice` exist — owner: by default just the two Kokoro voices); **Let me review the script before it renders** (on by default). The button reads **Write the script** or **Make video / Make short**; the time estimate is shown beside it.
- **Review the script**: outline on the left (Concepts / Worked example), the selected scene's segments on the right with cue tags, word counts and timing, the on-screen note, the Python check; click a line to edit it; **Ask for changes** reruns the writer with the feedback; **Render** in the title bar shows the total words and minutes.
- **Making**: the steps above as a list with timings, the layout-check frames as thumbnails, render progress per scene with time left, **Stop**. Failed or stopped videos show the step and **Try again** (resumes there).
- **Watch** (`/videos/[id]`): player (MP4 served with range requests), CC toggle when an `.srt` exists, chapters = scenes, transcript that follows playback, downloads, **Covers these claims** (links into the graph), **Make a short from this**, **Practice this** (opens the practice form with those claims), the short made from it (if any).

**Entry points:** a **Videos** door in the sidebar and a Videos section listing videos; ⌘K "New video" and the videos list; **Make a video** in a lesson's title-bar menu and in the graph's claim and subfield panels (all prefill **From**). Home stays Learn / Practice.

### 5.5 Machine checks before starting

`GET /api/videos/tools` reports: `~/tools/.venv` Python with `manim` and `kokoro` importable, `video_utils` present, ffmpeg found, LaTeX found, the Fish venv and voice (optional). The create form disables the button and names the missing piece with its install line from the skill's Environment Setup.

### 5.6 Rules settled after the builder check (the designer's calls)

- **Your edits are kept.** Each segment records whether the owner edited it. **Ask for changes** tells the writer to keep edited segments word for word unless the feedback names them. Owner edits are not held to the writer's word limits; the review screen shows the running word count and estimated length against the target instead.
- **Calibration only rewrites what nobody approved.** The post-audio length check (5.1) sends the script back to the writer only when review was off. With review on, the owner approved the length; the video renders as approved.
- **Claims covered.** Claims and fields: the writer gets those claims. A lesson: the claims extracted from that lesson (graph provenance). Files only: no claim list; **Covers these claims** is hidden and **Practice this** seeds the practice form with the video's title as a topic. Videos never add claims to the graph.
- **The layout loop.** The validator's fast check must reach 0 issues (blocking, as in the skill). The Vision model's screenshot findings are advisory: the coder must address or explain each one before `submit()`. Up to 6 validate rounds per video; at the cap with fast-check issues left, the video fails at the layout step with **Try again** (which resumes with a fresh round budget).
- **One render at a time.** Writing and review can happen for several videos at once, but only one video is in steps 4–9 at a time; others wait as `queued` ("Waiting for another video to finish"), first come first served.

## 6. Left to the builder

- Prompt wording beyond the verbatim skill sections; how much of the skill's Manim guidance goes into the coder's prompt versus examples.
- The exact JSON shapes of `submit_script` and the agents' tool results.
- How chapters and transcript timing are derived from `durations.json` (segment and sentence times are there).
- Concurrency inside one video (rendering scenes in parallel, up to half the CPU cores) — allowed if it keeps the app responsive.
- Polling versus server events for progress (practice polls; either is fine).
- Test strategy: fake `video_utils` runners for server tests (like the practice and Whisper tests), plus one real short rendered end to end on this Mac as the final check.
