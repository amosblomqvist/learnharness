# Video tuning: 3b1b style, visuals in sync with the script, comprehensible

Task (from the team notes, "Video Tuning - Noah"): improve the style toward 3Blue1Brown videos, make the visuals sync better to the script, make the videos comprehensible.

Research behind this plan (2026-12-01): the HN thread on tma.live (https://news.ycombinator.com/item?id=42590290), a read of Grant Sanderson's own code (3b1b/videos 2023–2026, ~1,700 scenes) and his FAQ/talks, the LLM→Manim literature (TheoremExplainAgent, Code2Video, manim-voiceover, and others), and Mayer's multimedia-learning principles. The findings are summarised where they drive a rule.

## 1. What is wrong today

**Sync (partly a plain bug)**
- Scene audio puts a 0.5 s pause between segments (0.4 s in shorts), but the coder's documented pattern resets its timer at every segment and pads only to the segment's own length. The picture runs a further pause-length ahead at each boundary: about 2 s by the fifth segment of a scene.
- The coder keeps time by hand (`e += 1.5`). It drifts with staggers (whose length it doesn't know), default 1 s `Write`/`wait` calls, Manim's frame rounding, and overruns that shift every later segment. The validator runs with `skip_animations`, so it can't see any of this. `scene_kit.Base` already times off `renderer.time` and counts the pauses, but `coder.ts` doesn't use it.
- "Never wait > 1 s; stretch the animation with `until()`" makes reveals finish long after their word.

**Visual plan too coarse.** One or two sentences of `on_screen` per 25–40 s segment; the coder invents the beats. Systems that pair each sentence with one planned visual action do much better (Code2Video: removing the planner cost ~40 points in quality and quiz scores).

**Style is UI-slideshow, not 3b1b.**
- A full-screen `FadeOut(Group(*self.mobjects))` at every concept change (Grant: 34 fade-all clears in 1,674 scenes; none of this form).
- 0.4–0.9 s animations with CSS ease-out curves (Grant: default 1 s with Manim's symmetric `smooth`; mean 2.2 s; ~30% of clip time is still holds).
- UI accent colours and slide headers (Grant: one colour per variable or concept for the whole video; on-screen text is labels, median 2 words).
- Concepts first, worked example last (Grant: concrete question or example first; "definitions are an ending point").
- `TransformMatchingTex` avoided (Grant uses it constantly, plus `TransformFromCopy` to carry a piece of the picture into the formula).

**Comprehension isn't checked visually.** The vision reviewer only sees frames taken just before full-screen clears, gets no narration, and is told to report layout only. Screenshots only fire on those clears, so the review setup itself pushes the coder toward a slideshow.

## 2. Decisions

Asked and answered by Noah:

| # | Decision |
|---|---|
| 1 | Scope: **both** full videos and shorts. Sync, timing, colour and review changes are shared; the short format's own rules (one continuous visual, header that tracks each step, rewind loop) stay. |
| 2 | Full videos follow the **3b1b order**: a concrete question or instance first, build the idea from it, name and define last, then a short worked example, then an optional wrap. This replaces the mandatory concepts-first rule. |
| 3 | **Persistent world**: no full-screen clears inside a scene. Remove only what is no longer referenced; park finished results small in a corner; a full clear is allowed only at a scene boundary. |
| 4 | **3b1b timing**: full videos 1–3 s with Manim's `smooth` easing, starting on the word and then holding still; no filler motion. Shorts: the same easing and start-on-the-word-then-hold, but 0.6–1.2 s. |
| 5 | **Colour legend + 3b1b palette**: the writer emits a per-video legend (symbol or concept → colour), and the coder uses it everywhere. Only 3b1b palette colours plus whites and greys; drop ACCENT, GOLD and the second TEAL. Background stays `#0c0c0f`. |
| 6 | **The writer emits beats**: `on_screen` becomes a list of beats per segment (cue + what happens), roughly one per sentence or clause. Each scene names its core visual. The review screen shows them. |
| 7 | **Hard sync check**: the validator logs each beat's cue time against when it actually starts. A beat more than 0.3 s late, or a segment more than 0.5 s over, is a `validate()` issue within the existing 6-round budget. Audio is untouched. |
| 8 | **Per-beat review frames**, each with the narration spoken during it. The reviewer checks layout plus sync and comprehension. **Advisory**, as today. |
| 9 | **Thinking pauses, sparingly**: full videos get one prediction question per core idea, with a ~2.5 s silent hold before the reveal, and one misconception refuted where a real one exists. Shorts: none. |
| 10 | **New parts and split**: `part` becomes `question` / `build` / `example` / `wrap`. The review outline groups by those. Create-form split: ~10% question → ~60% build → ~25% example → ~5% wrap. Old videos keep showing their old groups. |
| 11 | **The app's prompts own the video rules.** Drop the "verbatim from the skill" header, and log a decision that the app now diverges from `/notes-to-video` on purpose. |
| 12 | **Named layout zones**: a few 3b1b-shaped zones. `place(m, zone)` auto-fits. Overlap reports name the zone and a suggested move. Free coordinates are still allowed. |
| 13 | **Full videos: labels only.** No scene headers. On-screen text is labels of 4 words or fewer attached to their objects, formulas, and at most one posed question per scene. The video title appears only on the opening frame. |

Defaults picked by Claude (Noah: "go with what you recommend"):

| # | Default |
|---|---|
| 14 | Verification: unit tests, plus real renders before and after: one 5-minute full video (the shortest preset) and one short on the same topic. The video runtime is installed through the app's own runtime setup. |
| 15 | The legend's colours: BLUE `#58C4DD`, TEAL `#5CD0B3`, GREEN `#83C167`, RED `#FC6255`, PINK `#D147BD`, ORANGE `#FF862F`, PURPLE `#9A72AC`. YELLOW `#FFFF00` is reserved for "look here" highlights and is not a legend colour. Whites and greys (`#FFFFFF`, `#DDDDDD`, `#BBBBBB`, `#888888`) are for everything unnamed. 1–7 entries, each colour used once. |
| 16 | Timing defaults: lead 0.2 s (an animation starts 0.2 s before its keyword); late tolerance 0.3 s; overrun tolerance 0.5 s; default beat run time 1.5 s full and 0.8 s short. |
| 17 | Beat density: no more than 30 spoken words (full) or 20 (short) between consecutive beats, counting the segment's start and end. That is about 11 s and 7 s. |
| 18 | `{PAUSE}` is a reserved cue. It may only follow a `?`, at most one per scene, full videos only. Kokoro inserts 2.5 s of silence there, and the cue's time is where the silence starts. |
| 19 | Segments per scene: `question` and `wrap` scenes have 1–3; `build` and `example` scenes have 3–5 (as now). Full videos must start with a `question` scene and contain a `build` and an `example`; `wrap` is optional. Parts appear in that order. Segment word ranges are unchanged. |
| 20 | The split is computed in seconds, rounded to 15 s, and shown as m:ss ("0:30 question → 3:00 build → 1:15 worked example → 0:15 wrap"). |
| 21 | A mid-scene full clear is a validator issue (`[CLEAR]`), not just a prompt rule. |
| 22 | Old projects keep working: the scene header still defines `seg_dur, cue_t, until, sync, fill`; the old helpers stay importable; old records with `part: "concepts"` and `onScreen` still display. |

## 3. Design

### 3.1 Script shape (writer → coder)

```ts
type ScenePart = "question" | "build" | "example" | "wrap";
interface VideoBeat { cue: string; show: string }            // show: what happens on screen at that cue
interface LegendEntry { name: string; color: LegendColor; meaning: string }
interface VideoSegment { key; text; beats?: VideoBeat[]; onScreen?: string /* legacy */; edited? }
interface VideoScene { name; title; part: ScenePart | "concepts" /* legacy */; visual?: string; segments }
interface VideoScript { …; legend?: LegendEntry[] }
```

`submit_script` changes:
- `scenes[].visual`: the core visual this scene builds and keeps.
- `scenes[].part`: the new enum.
- `segments[].beats[]` (`cue`, `show`) replaces `on_screen`.
- A top-level `legend[]` (`name`, `color`, `meaning`).

The writer's prompt documents the rest.

`validateScript` adds:
- part order;
- segments per part;
- legend rules;
- a scene `visual`;
- the beat ↔ cue match: the same cues, in the same order, each with a non-empty `show`;
- beat density;
- the `{PAUSE}` rules.

Segments the owner edited are skipped, as today. `keepEdits` keeps an edited segment's old beats along with its text.

### 3.2 Python helpers: `python/video_utils/beats.py` (new)

Imported by the scene header. Its names win over `manim_helpers`.

**Colour**
- `PALETTE`, plus BLUE/TEAL/GREEN/YELLOW/RED/PINK/ORANGE/PURPLE as `ManimColor` with the values above. This fixes the TEAL override in `manim_helpers`.
- `HIGHLIGHT` = YELLOW.
- `LEGEND_COLORS`.
- `load_legend(path) -> {name: ManimColor}`; an empty dict when the file is missing.

**Timing**
- `use_durations(path)`.
- `BeatScene(Scene)`, `BeatMovingScene(MovingCameraScene)` and `BeatThreeDScene(ThreeDScene)` share one mixin. Single inheritance keeps the validator's subclassing working.
- Segment keys are global, so a segment finds its scene. Its start counts the pauses before it.

Methods:

| Method | What it does |
|---|---|
| `self.beat(seg, cue, *anims, run_time=None, lead=None, **kw)` | Hold until `cue − lead`, then play at natural length. With no `anims` it is a hold marker, e.g. a `{PAUSE}` beat. |
| `self.flow(seg, cue, *anims, lead=None, **kw)` | Continuous motion that ends where the cue's beat starts (`cue − lead`): `run_time` = time left (at least 0.3 s), `rate_func=linear` unless given. It does not count as the cue's beat. |
| `self.end_segment(seg)` | Logs an overrun, then holds to where the next segment starts, or to the scene's end. |
| `self.hold_until(t)` | Holds still until absolute scene time t, ending on the nearest frame when rendering. |
| `self.cue_time(seg, cue)`, `self.word_time(seg, word, nth=1)` | Absolute times in the scene; `word_time` also takes a phrase. |
| `self.pace()` | The default run time: 1.5 s full, 0.8 s short. |

Every beat and segment end is logged in `self._sync`. An unknown segment or cue raises with the valid names, so the validator reports a CRASH that names the fix.

**Zones**

`zone(name)` returns the box. `place(m, zone, align=None, buff=0.15)` shrinks m to fit (never enlarges) and moves it into the zone. `zone_of(point)` serves the validator's messages.

| Zone | Full video (x / y) | Short (x / y) |
|---|---|---|
| `top` | [−4.2, 4.2] / [2.2, 3.5] | [−4.1, 3.6] / [3.9, 5.76] |
| `ul` | [−6.5, −4.4] / [1.4, 3.5] | [−4.1, −1.5] / [2.2, 3.7] |
| `ur` | [4.4, 6.5] / [1.4, 3.5] | [1.0, 3.6] / [2.2, 3.7] |
| `stage` | [−6.5, 6.5] / [−2.8, 2.0] | [−4.1, 3.6] / [−3.9, 3.7] |
| `left` / `right` | x split at ±0.25 | — |
| `upper` / `lower` | — | split at y = 0 |
| `bottom` | [−6.5, 6.5] / [−2.8, −1.8] | — |

All zones stay above the caption band.

**3b1b idioms**

| Helper | What it does |
|---|---|
| `highlight(m)` | A yellow `SurroundingRectangle`, stroke 2. |
| `focus(scene, *keep, opacity=0.2)` / `unfocus(scene)` | Dims everything else (save_state / Restore). |
| `link(src, dst, arc=-45°)` | `TransformFromCopy` with `path_arc`. |
| `rearrange(a, b, **kw)` | `TransformMatchingTex` with `path_arc` 45°. |
| `label(m, text, direction=DOWN)` | A backstroked `CText` next to m. |
| `park_result(m, zone="ul", scale=0.7)` | Returns a `MoveToTarget`. |
| `backstroke(m)` | Puts a black stroke behind m. |
| `sweep(tracker, value, run_time)` | Animates a tracker with `rate_func=linear`. |

**Screenshot mode.** When the validator turns it on, each beat captures the resting frame of the beat before it, just before the new beat plays, plus one at each segment end. It writes `review/<stem>/frames.json`: `[{file, scene, seg, cue, from, to}]`, where `from` and `to` are scene-relative seconds of the narration that frame is up for.

`manim_helpers.py`:
- `header_to` uses `smooth` at 0.8 s.
- Drop the TEAL and GOLD overrides of Manim's colours (GOLD stays only for old code; it is not in the prompt).
- Everything else stays for old scene files.

### 3.3 Validator: `validate_scenes.py`

- **Sync issues** for scenes built on the mixin, from `scene._sync` and the cue list in durations.json:
  - `[SYNC-LATE] s2_seg3 {CUE}: starts 0.84 s after its cue`
  - `[SYNC-OVERRUN] s2_seg3: runs 1.20 s past its narration`
  - `[SYNC-MISSING] s2_seg3 {CUE}: no beat`
  - `[SYNC-SCENE] Scene2_X fires s3_seg1, which belongs to Scene3_Y`
  - `[SYNC-NONE] Scene2_X: not a BeatScene; fire every cue with self.beat()` for a scene class that has cues in durations.json but doesn't use the mixin.
- `[CLEAR] Scene2_X at 12.3 s: the screen was emptied mid-scene; keep the scene's visual` when the content is empty after a play or wait, more than 0.5 s in and more than 1 s before the scene ends.
- Overlap and overflow lines add each object's zone and the smallest move that separates them.
- `--screenshots`: per-beat frames plus `frames.json` for beat scenes; the old clear-triggered frames for the rest.
- Out-of-bounds checks use the camera's frame in moving-camera scenes, and zone names in messages say where an object appears on screen.
- A problem that persists across snapshots is reported once.
- A scene picture running more than 0.5 s past its audio also gets `[SYNC-OVERRUN]` on its last segment.
- The validating class subclasses the scene class itself (with a checking mixin in front), so helper methods, class constants and `super()` work.
- The `TOTAL: N issues` line is unchanged.

### 3.4 TTS: `tts_kokoro.py`

A `{PAUSE}` cue adds 2500 ms of silence after the sentence it follows (on top of the normal sentence gap). Its cue time is the end of that sentence. Other backends ignore it (the app uses Kokoro only).

### 3.5 App code

**`core/videos.ts`**
- The types above, `LEGEND_COLORS`, `PAUSE_CUE`.
- `allocation(minutes)` returns `{question, build, example, wrap}` in seconds.
- The new `validateScript` rules.

**`writer.ts`**
- The schema, `toScript`, `keepEdits` (beats too).
- `writerPrompt` with the new split.

**`coder.ts`**
- The header adds `from video_utils.beats import *`, `use_durations(DURATIONS_FILE)` and `LEGEND = load_legend(DURATIONS_FILE.with_name("legend.json"))`, and keeps the old line. `HEADER_BLOCK` matches the old and new forms.
- `coderPrompt` lists, per scene: its visual; per segment: narration, then its beats with cue times ("`{CUE}` at 3.2 s: show …"); legacy `onScreen`; and the legend.

**`server/videos.ts`**
- Writes `legend.json` (the script's legend) into the audio folder before the coder runs.
- `screenshots()` reads `frames.json`. Each frame gets a note: the words spoken between `from` and `to`, taken from durations.json word timings, and the planned `show` for that beat.
- Falls back to the cue-time render frames as today.

**`reviewer.ts`**
- Takes frames with notes.
- New system prompt: layout as before, plus:
  - the thing being named is visible and is the focus;
  - numbers and labels match the words;
  - no narration duplicated as on-screen text;
  - the legend is followed and yellow is used only for highlights;
  - no unreferenced clutter;
  - full videos have no slide headers.
- Advisory.

**UI**
- `script-review.tsx`: the outline groups question / build / concepts (legacy) / worked example / wrap. Each segment shows its beats (cue tag + show), or the legacy "On screen". Each scene shows its visual, and the legend is shown once.
- `create-form.tsx`: the new split text.

### 3.6 Prompts (rewritten, app-owned)

**`writer.md`**
- The 3b1b structure: question → build → name → example → wrap. One aha sentence the video builds to. Concrete before abstract.
- Beats: one per sentence or clause, `show` naming objects, colours and what leaves.
- The scene `visual`.
- The legend.
- `{PAUSE}` prediction questions and misconception refutation.
- Labels of 4 words or fewer, never narration on screen.
- The TOP RULE block keeps its exact markers, because `clarity.ts` slices it out.

**`writer-short.md`**: the same beats and legend; no `{PAUSE}`; the short format otherwise unchanged.

**`coder.md`**
- The beat API instead of `e +=` bookkeeping.
- The persistent world with no mid-scene clears.
- 3b1b motion: `smooth`, 1–3 s, then hold.
- Colour from `LEGEND`, yellow only for highlight.
- Zones.
- The 3b1b idioms: `link`, `rearrange` (TransformMatchingTex with isolated parts), focus by dimming, a camera zoom-out to reveal context, ValueTracker sweeps.
- Labels only: no headers in full videos.
- Equations: rearrange in place; derive line by line downward with copies.

**`coder-short.md`**: the same mechanics, at the short's 0.6–1.2 s pace; its format rules stay.

## 4. Verification

1. `npm run typecheck`, `npm run lint`, `npm test`, with new tests for:
   - the script rules (parts, beats, density, legend, PAUSE);
   - the split;
   - the writer's schema mapping and `keepEdits` with beats;
   - the header (new and old both rewrite);
   - the coder prompt (beats, cue times, legend);
   - `legend.json`;
   - the screenshot notes from `frames.json`;
   - the reviewer prompt;
   - the review UI (beats, new groups, legacy groups).
2. Python, with the runtime's video env:
   - a fixture scene file and durations.json exercise `beat`, `flow`, `end_segment`;
   - the sync report (on-time, late, overrun, missing);
   - `[CLEAR]`;
   - overlap move suggestions;
   - screenshots and `frames.json`;
   - Kokoro `{PAUSE}` timing.
3. Real renders, on the same topic and settings:
   - "before": HEAD in a git worktree;
   - "after": this branch;
   - one 5-minute full video and one short each.
   - Compare frames at cue times. Noah watches both.

## 5. Out of scope

- Elastic audio (decision 7 picked the hard check).
- A separate storyboard agent (decision 6 picked writer beats).
- A frames-only quiz metric.
- A saturation post-pass.
- Changing the short format's structure.

## 6. Merged with the `videos` branch (2026-12-01)

The `videos` branch landed alongside this work. The merge keeps everything there and puts this design on top:
- **Prompts.** One `writer.md` and one `coder.md`; each kind's short rules sit under `# Shorts only:` (the files above named `*-short.md` are gone). The writer keeps that branch's "Teach it the way 3Blue1Brown does" top rule and its Elaboration Theory sequencing, mapped onto this design's four parts (the epitome and elaborations are the build; the synthesis closes each scene and the wrap). The coder's full-video rules are this design's.
- **Pacing.** Narration is paced to 150 words a minute for every voice by `video_utils/pace.py`. When it stretches speech it keeps every gap as it was, so a `{PAUSE}` keeps its 2.5 s and the cues after it stay on their words. Cloned voices (`tts_zonos.py`) honour `{PAUSE}` the same way as Kokoro.
- **New video form.** That branch removed all the form's subtext, the time split included; the split stays in the writer's prompt only.
