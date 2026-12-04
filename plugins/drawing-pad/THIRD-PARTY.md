# Attribution and licenses

## Handwriting contribution (adapted mechanics)

Pressure-sensitive strokes, whole-stroke segment-distance erasing, undo history,
mouse/stylus pointer handling, and frozen background composition are adapted from:

- Repository: https://github.com/hrdkj/learnharness
- Branch: `codex/handwriting-contribution`
- Reviewed commit: `48dd022`
- Files: `src/core/question-writing.ts`, `components/question-writing.tsx`,
  `components/question-writing-capture.ts`
- License: AGPL-3.0-only, the same license as LearnHarness and this plugin.

This is plugin-owned code using public host capabilities, not a copy of the
contribution's private native UI integration. The plugin adds per-session lifetime,
settings, submission interception, and practice-specific acceptance/reset behavior.
