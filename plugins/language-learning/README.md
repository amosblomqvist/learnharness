# Language Learning

Language Learning is one plugin with two parts:

- **Text-to-speech** (`src/speech/`): listening and dialogue questions. Read [src/speech/README.md](src/speech/README.md).
- **Language repository** (`src/repository/`): language sessions that record the words and phrases a learner shows. It also holds the typed task, the lesson summary card, the practice drills and the word page on Home. Read [src/repository/README.md](src/repository/README.md).

Which languages are supported, and how each one is handled: `docs/language-support.md` in the repository.

It is not built into a LearnHarness release yet. In a release that has it built in, enable it in **Settings → Core plugins**. Its id is `language-learning`. Its files live in `<learning data>/core-plugin-data/language-learning/`.

The plugin has one settings page with two sections: **Text-to-speech** first, then **Language repository**.

The speech part hands the repository's word page its player, its single playback slot and its "can speak this language" check (`src/main.ts`), so a Play on the page stops any other playback of the plugin.

A pronunciation click on the word page sends the word, its meaning and up to two of the learner's sentences to the model pinned as extractor. **Process now** on that page also calls models: it runs extraction on the language chats and then the assessments that are due.

The language sessions sit in one **Languages** group in the sidebar. The prompt pieces are in `src/prompts/`; `tests/prompts.test.ts` and `tests/code-strings.test.ts` pin their text and the model-facing strings in the code.

Tests: `npm test` runs every test under `tests/`: the top-level tests, `tests/speech/` and `tests/repository/`, whose folders follow those of `src/repository/`.
