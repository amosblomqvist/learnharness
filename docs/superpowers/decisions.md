# Decisions made during autonomous implementation

The owner asked for autonomous implementation of plans 1–6 without questions (2026-11-29). Each judgment call that the approved design did not settle is logged here with its reason, so it can be reviewed and reversed.

| # | Plan | Decision | Reason |
|---|---|---|---|
| 1 | All | Keep `Chat`'s orchestration logic in `components/chat.tsx` and `SessionModel` unchanged; replace only what they render. | `chat.tsx` (3,074 lines) mixes turn, steer, recovery and plugin logic into the view. Rewriting it risks regressions the design explicitly wanted to avoid; replacing the presentation achieves the same look. |
| 2 | 1 | Theme engine stays in code for now; the default theme becomes the Warp palette. Removing the theme picker UI happens with the settings rebuild (plan 2). | `tests/themes.test.ts` pins the default theme to the CSS literals; changing both keeps one source of truth without a risky engine removal. |
| 3 | 1 | Internal protocol names (`LH_*` env vars, `x-learnharness-*` headers, `Symbol.for("learnharness.*")`) are not renamed. | They are not user-visible identity; renaming them would touch engine code and break upstream merges. The product name, app ID, package name and data folder are renamed. |
| 4 | 1 | "Guess" confidence = `min(65, ceil(100/n) + 10)`; Fairly sure = 70; Certain = 90. Answered cards map back with ≥ 85 Certain, ≥ 66 Fairly sure, else Guess. | Implements the approved "just above chance" rule (35 for 4 options, 60 for 2) for every option count. |
| 5 | 1 | "I don't know" answers show "You didn't know" in neutral text, with the correct option still marked green. | Neither right nor wrong applies; red would punish an honest answer. |
| 6 | 6 | Dictation will use the owner's already-downloaded `mlx-community/whisper-large-v3-turbo` model (Hugging Face cache) rather than downloading a whisper.cpp model. | The owner said the model is already downloaded; the large-v3-turbo copy on disk is the MLX build. |
