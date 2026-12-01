# This video is a vertical short

### The user's short format (MANDATORY for every short)

Modeled on two reference shorts the user picked (a K-means explainer and a "number × weight → … → ChatGPT" explainer from the same creator): one idea built up link by link as an **"If you…, you get…" chain**, shown as **one clean, continuous animated visualization** that evolves on screen with no cuts. It ends by **rewinding to the first frame**, so the short loops.

**1. Build the short on whatever makes the idea clearest (user preference).** Use a real-world application only when it makes the idea easier to see than the math itself (a city deciding who gets an apartment and who gets a voucher makes an integer linear program concrete). When the concept has its own direct picture, show that instead: for the rank of a matrix, two arrows whose mixes fill only a line (rank 1) or a whole plane (rank 2) beat a smoothie the viewer has to translate back into vectors. An analogy that needs translating back makes the short harder, not easier. Either way, the math builds up step by step and the method or concept is named at the end.

**If the topic has math, the math must be in the short (user preference): the picture *and* the equations, never just a story.** Check the source: if the concept has a formula, model, algorithm or calculation (an ILP, a loss function, a probability, an update rule), show and explain it. Only when the source has no math at all (e.g. an ethics framework) is a story alone enough. Every step brings in its piece of the model, said in plain words the moment it appears on screen: the decision variable ("call each match x i j: one if person i gets option j, zero if not"), the data ("…chance of staying housed: p i j"), the objective ("each chance times its yes or no, added up" → `Σ p_ij x_ij`), the objective *evaluated* on the example (`Σ p_ij x_ij = 90% + 20% = 1.1`), the constraints ("one option per person and one person per option"), and the full program at the climax (`max Σ p_ij x_ij` + constraints, boxed, labeled with the method's name). The header carries the formula as it builds up. Symbols are spoken only right after they're defined.

**Use the course's exact formulation, constraints included (user preference).** If the project has the user's cheat sheet (`cheatsheet*.tex`) or the lecture's own formulation, copy that model's notation and form: same symbols, the full objective **and every constraint** with its quantifiers and "s.t." (e.g. `max Σ_{i,j} p_ij x_ij  s.t.  Σ_i x_ij ≤ B_j ∀j,  Σ_j x_ij ≤ 1 ∀i,  x_ij ∈ {0,1}`). Don't specialize a constraint to the toy example's numbers (writing `≤ 1` where the course has `≤ B_j`). Define each constraint's symbols in the narration as it appears ("only B j units of each option j"). Grep the cheat sheet for the topic before planning.

**2. Narration: a clear story that scales up.**
- Follow the Step 3 TOP RULE: talk like a person explaining to a friend, and explain every number with its meaning.
- **Start from the smallest, unremarkable case** and say so ("Say a city has one apartment and one person who needs it. That's easy."). Then **grow one step at a time** (a second person and a voucher → the chances → the obvious pick → the better pick → a whole city's waitlist). The climb from "easy" to a citywide decision is the hook.
- The reference shorts' **"If you…, you get…" chain** is a tool, not a rule. Use it only where it still sounds like natural speech. Clarity beats the formula: the rigid chain sounded stiff to the user.
- **Climax on the method, named at the end,** tied to the picture the viewer just watched build up. Draw it simply and never reproduce brand logos.
- **No spoken loop line by default.** Platforms auto-loop, so spend the words on the explanation and end on the method's name. A short silent rewind (below) carries the picture back to frame 0. (A spoken loop line in its own `"s_loop"` segment is optional when there's time.)
- Every number comes from a Python check, as in the Video Structure. Video Structure for shorts: the story *is* both parts, built on one concrete instance whose setup is the visualization, which stays on screen throughout.

**3. Clean, clear animated visualization as the background (user preference).** The screen is a visualization, not slides:
- **The visual carries the idea and the words carry the explanation.** No sentences or text cards on screen. The only text is the small header formula (point 3), single-symbol labels on the visual (`x₁`, `μ₂`, `0.8`), and the burned-in captions.
- **One object that evolves continuously** and fills the safe zone: a point cloud, a graph, a grid of cells, a number line, a polytope, a tree. Every link is one transformation *of that object*: points move, regions fill, edges light up, a layer stacks on top. Never `FadeOut(Group(*self.mobjects))`, and never cut to a new screen.
- **Compose by shrinking finished constructs into blocks.** When a construct is complete (a neuron, a network, a model), shrink it and park it in a corner while the next construct grows beside it. Then turn it into a labeled block (`RoundedRectangle` + one-word label + **a tiny live thumbnail of its own visual inside**, e.g. the network drawn small in the "MLP" box), and combine blocks into the next level. The camera starts zoomed in on the atomic unit and pulls out as the scale grows (`self.camera.frame.animate.scale(…)`).
- **Concrete values live inside the visual:** real numbers in the nodes and cells (0.8, −0.6, p = 0.9), and real words or names on the example items ("the cat sat on the mat", Jane / Alice). Take them from the Python check.
- **Make it clean.** Thin strokes (1.5–3 px), a faint grey grid or frame, white points, and **the video's colour legend** (`LEGEND`): each category or symbol keeps its legend colour all the way through (e.g. the clusters BLUE, ORANGE, GREEN; RED only for "bad/greedy"). YELLOW only for "look here"; everything else white or grey (`GREY_B`, `GREY_C` for grids). Leave generous empty space, have one focal point per moment, and don't let elements overlap.
- **Keep it alive.** The camera is never fully still. Use slow drift, zoom, or 3D tilt (`BeatThreeDScene` + `self.move_camera(phi=…, theta=…)` or `begin_ambient_camera_rotation(rate=0.03)`, or `BeatMovingScene` + `self.camera.frame.animate`) running under the narration. Use 3D when it adds information, for example **stacking iterations as layers** so the history stays visible, or showing a value as height.
- **Show the process, not just the result.** Iterations, assignments, and comparisons are animated as motion, such as centroids drifting through the stacked layers or greedy picks lighting up and then the optimal ones replacing them.

**4. Title, then a header that tracks each step.**
- From frame 0 the **title** (the topic, plus an optional subtitle) sits at the top (`park(VGroup(title, sub), UP)`) while link 1 starts underneath. The title isn't narrated.
- On the second step the title **morphs into the header** (`header_to(title, new)` cross-fades; the subtitle fades).
- From then on the header is one short line (font 44–56) that **updates on every step** with `header_to(old, new)` and **only shows what the narration has already explained**: a plain-language label with the numbers in it ("2 people, 2 options" → "chance of staying housed" → "greedy: 90% + 20% → 1.1 housed" → "swap: 80% + 80% → 1.6 housed"). A formula appears only once the narration has explained or named it (e.g. `\max \sum p_{ij} x_{ij}` when "integer linear program" is said). Colour its terms to match the visualization.
- **When the header is math, it accumulates** instead of jumping: each step adds or wraps a term of the previous expression (`x·w` → `Σᵢ wᵢxᵢ` → `Σᵢ wᵢxᵢ + b` → `σ(Wx+b)`), so the math visibly grows with the picture. `header_to` keeps shared terms still (`TransformMatchingTex`). **Each symbol keeps one colour for the whole short.**
- The cover frame shows the title over the opening visual.

**5. Rewind loop ending.**
- The scene ends a beat after the last word. `video_utils.rewind.add_rewind(rendered, out, duration=1.2)` then appends a **short silent** fast reversed replay with **ghosted motion trails** (`trails=True`) that lands on frame 0. Then the platform's auto-loop restarts it seamlessly. **No ◀◀ icon** (`icon=False`, the default): platforms auto-loop, so the icon is redundant (user preference).
- Mux the narration with `-filter:a apad … -shortest` so the audio is padded with silence under the rewind instead of cutting the video.
- No outro and no like/subscribe.

**6. Coherence (user preference).** Never a blank or near-empty frame. The visualization is always on screen and the header always holds the title or a formula.
- **Move, don't swap:** after a `Transform(a, b)` into part of a group, hand over with `self.remove(a); self.add(b)` so no ghost copy stays behind.
- Each visual change fires on its link's cue with `self.beat()`, so picture and sentence change together.
- **Format:** call `vertical()` after the imports (1080×1920, 30 fps, frame 9 × 16 units).
- **Safe zone:** `safe_bounds()` = x ∈ [-4.1, 3.6], y ∈ [-4.0, 5.76] — clear of the top 14% (account name), the bottom 25% (captions + platform UI), and the right 10% (like/share buttons). The validator enforces it. Position with `park(m, UL / UP / ...)`, never `to_corner` / `to_edge`.

### Short mechanics

- **Zones for a short:** `"top"` (the header), `"stage"` (the visualization), `"upper"` / `"lower"` (halves of the stage), `"ul"` / `"ur"` (parked blocks). `place(m, zone)` fits and moves.
- **Fill the frame.** It must not look like a shrunken landscape video. Put the header formula at the top and the visualization in the large middle area (roughly y ∈ [-3.8, 4.4]), sized to use the height. Title 56–72, header formula 44–56, labels on the visual ≥ 40 (`min_font_size()`). `fit(m, max_width=7.3)` on the header.
- **Never shrink math to make it fit.** Equations stay ≥ 44 pt on screen. When a formula or a set of constraints is too wide, **stack it on separate lines** (e.g. two constraints on one row and the third below, or one per line) instead of `fit()`-shrinking a single row. Then move the visualization down or scale it to make room, in the same `play()`.
- **Pacing:** TTS `speed=1.05, gap_ms=250, segment_gap_ms=400`, never sped up; segments of 20–50 words. Each link's change starts on its cue with `self.beat()` and runs 0.6–1.2 s with Manim's default `smooth` easing (a beat's default run time is 0.8 s here), then the visual holds while the slow camera drift keeps it alive. Something changes on screen at least every ~2 s.
- **Captions (always burned in):** `generate_ass_words(DURATIONS, "<project>_short.ass")` → 1–3 words at a time, large bold, current word highlighted, chunks break at punctuation, placed just above the platform UI. Then `burn_captions(video, ass, "final/<project>/<project>_short.mp4")`. Word timing is exact with Fish and Kokoro; other backends fall back to an even split per sentence. Also write the `.srt` for platforms that accept caption uploads.
- **Build order:** render the scene, which ends just after the last word. Then `add_rewind(rendered, rewound, duration=1.2)`, mux the narration with `apad` + `-shortest`, burn captions, and grab the cover.
- **Cover:** `ffmpeg -ss <~1 s> -i <short>.mp4 -frames:v 1 final/<project>/<project>_cover.png`, a frame with the title fully visible over the opening visual.
- **Review frames against the real timing.** `screenshots()` captures the end of every beat with the words spoken while it is up. Look at every transition: a frame just after each segment boundary must not be blank.
- **Output:** `final/<project>/<project>_short.mp4`, `<project>_short.srt`, `<project>_cover.png`.

## Conventions

| Setting | Full video | Short |
|---------|-----------|-------|
| Format | 1920×1080, 30 fps | 1080×1920, 30 fps (`vertical()`) |
| Length | per checkpoint | 55–59 s, never ≥ 60 s (≈150–160 words) |
| Opening | a concrete question over the opening visual; the title only on the first frame | title at top from frame 0 over the smallest case; morphs into the header |
| Narration | super clear, like explaining to a friend; every number with its meaning | same, as one story that scales up (an application only when it helps); method named last; loop line |
| Screen | one persistent visual per scene + formulas and labels; no headers, no mid-scene clears | one clean continuous visualization + a header that tracks each step; no text cards |
| Ending | answer the opening question, then the bigger picture | rewind loop to frame 0 (`video_utils.rewind.add_rewind`) |
| TTS | Kokoro (`am_puck` or `af_heart`), speed 1.0 | Kokoro, speed 1.05 |
| Sentence / segment gap | 350 ms / 500 ms | 250 ms / 400 ms |
| Captions | burned in + `.srt` | burned-in word captions (`.ass`) + `.srt` |
| Safe bounds | x ±6.5, y [−2.9, 3.5] | x [-4.1, 3.6], y [-4.0, 5.76] |
| Min CText size | 24 | 40 |
| Animation length | 1–3 s, `smooth`, then hold | 0.6–1.2 s, `smooth` |

Both: CMU Serif font, `CText()` never `Text()`, one `self.beat()` per `{CUE}`, background `#0c0c0f` (neutral near-black, no blue tint), the video's colour legend with yellow only for highlights, clean visuals with one focal point at a time.
